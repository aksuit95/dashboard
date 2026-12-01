import { unstable_cache } from "next/cache";
import { latestDataTime } from "@/lib/format";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import type { IndexMarket } from "@/lib/market/market-liquidity";
import { collectMarketFunds, collectMarginLoans, collectFundBalance, collectFundFlows, dateBefore, kofiaPublishedAmountUnit, kofiaReleaseWindow, type Dated } from "./market-liquidity-kofia";
import { collectCashIndex, collectDerivativeTotals, collectForeignFutures, collectPutCall, collectPutCallSeries, collectVolatilityIndex, readPublishedCashIndex } from "./market-liquidity-krx";
import { readBaseLiquidityPublication, readKofiaPublication, selectPublishedSeries, type PublishedSeries } from "./market-liquidity-publication";

function cached<Args extends string[], Value>(id: string, collect: (...args: Args) => Promise<Value>, revalidate = 1_800) {
  return unstable_cache(async (...args: Args) => ({ value: await collect(...args), collectedAt: new Date().toISOString() }),
    ["market-liquidity-v4", id], { revalidate });
}

async function available<T>(load: Promise<{ value: T; collectedAt: string }>) {
  try { return { ...await load, error: null }; }
  catch (error) { return { value: null, collectedAt: null, error: error instanceof Error ? error.message : "통계 수집 실패" }; }
}

const funds = cached("cash-published-unit", (from, through) => collectMarketFunds(from, through, kofiaPublishedAmountUnit));
const credit = cached("credit-published-unit", (from, through) => collectMarginLoans(from, through, kofiaPublishedAmountUnit));
const inflows = cached("fund-flow-published-unit", (from, through) => collectFundFlows(from, through, true, kofiaPublishedAmountUnit));
const inflowsExEtf = cached("fund-flow-ex-etf-published-unit", (from, through) => collectFundFlows(from, through, false, kofiaPublishedAmountUnit));
const principal = cached("fund-principal-published-unit", (from, through) => collectFundBalance(from, through, "principal", kofiaPublishedAmountUnit));
const nav = cached("fund-nav-published-unit", (from, through) => collectFundBalance(from, through, "nav", kofiaPublishedAmountUnit));
const kospi = cached("kospi", (from, through) => collectCashIndex("KOSPI", from, through));
const kosdaq = cached("kosdaq", (from, through) => collectCashIndex("KOSDAQ", from, through));
const derivativeTotals = cached("derivatives", collectDerivativeTotals);
const foreignFutures = cached("foreign-futures", collectForeignFutures);
const volatility = cached("volatility", collectVolatilityIndex);
const putCall = cached("put-call", (date, volume) => collectPutCall({ date, optionVolume: Number(volume) }), 86_400);

function kstDay(now: Date) {
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

function usePublication() {
  return process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
}

function publishedKofia<T extends Dated>(name: string, series: PublishedSeries<T> | undefined, through: string, expected?: string) {
  const result = selectPublishedSeries(series, through);
  const latest = result.value?.at(-1)?.date;
  if (!result.error && expected && latest && latest < expected) {
    return { ...result, error: `${name} · ${expected} 기준 자료 반영 대기 · ${latest} 자료 표시` };
  }
  return result;
}

export async function loadLiquidityFunds(now: Date) {
  const through = kstDay(now), from = dateBefore(through, 400);
  if (usePublication()) {
    const saved = await readKofiaPublication() ?? await readBaseLiquidityPublication();
    const expected = kofiaReleaseWindow(now)?.expected;
    return { balance: publishedKofia("투자자예탁금", saved?.balance, through, expected), loans: publishedKofia("신용융자", saved?.loans, through, expected) };
  }
  const [balance, loans] = await Promise.all([available(funds(from, through)), available(credit(from, through))]);
  return { balance, loans };
}

export async function loadEquityFunds(now: Date) {
  const through = kstDay(now), from = dateBefore(through, 400), balanceFrom = dateBefore(through, 100);
  if (usePublication()) {
    const saved = await readKofiaPublication() ?? await readBaseLiquidityPublication();
    const expected = kofiaReleaseWindow(now)?.expected;
    return {
      including: publishedKofia("주식형 순설정액", saved?.including, through, expected),
      excluding: publishedKofia("주식형 순설정액 ETF 제외", saved?.excluding, through, expected),
      fundPrincipal: publishedKofia("주식형 설정원본", saved?.principal, through, expected),
      fundNav: publishedKofia("주식형 순자산", saved?.nav, through, expected),
    };
  }
  const [including, excluding, fundPrincipal, fundNav] = await Promise.all([
    available(inflows(from, through)), available(inflowsExEtf(from, through)),
    available(principal(balanceFrom, through)), available(nav(balanceFrom, through)),
  ]);
  return { including, excluding, fundPrincipal, fundNav };
}

export async function loadLiquidityIndices(now: Date) {
  const through = reviewedCloseSession(now, 0), from = dateBefore(through, 400);
  if (usePublication()) {
    const saved = await readBaseLiquidityPublication();
    return { KOSPI: selectPublishedSeries(saved?.KOSPI, through), KOSDAQ: selectPublishedSeries(saved?.KOSDAQ, through), through };
  }
  async function index(market: IndexMarket) {
    const live = await available((market === "KOSPI" ? kospi : kosdaq)(from, through));
    if (live.value) return live;
    try { return { value: await readPublishedCashIndex(market, from, through), collectedAt: null, error: live.error }; }
    catch { return live; }
  }
  const [KOSPI, KOSDAQ] = await Promise.all([index("KOSPI"), index("KOSDAQ")]);
  return { KOSPI, KOSDAQ, through };
}

export async function loadLiquidityDerivatives(now: Date) {
  const through = reviewedCloseSession(now, 160);
  const from = dateBefore(through, 95);
  if (usePublication()) {
    const saved = await readBaseLiquidityPublication();
    const totals = selectPublishedSeries(saved?.totals, through);
    const foreign = selectPublishedSeries(saved?.foreign, through);
    const vkospi = selectPublishedSeries(saved?.volatility, through);
    const dates = new Set(totals.value?.slice(-10).map(point => point.date));
    const putCallSeries = selectPublishedSeries(saved?.putCall, through);
    const ratio = (putCallSeries.value ?? []).filter(point => dates.has(point.date));
    const ratioCollectedAt = ratio.length ? putCallSeries.collectedAt : null;
    return { totals, foreign, vkospi, ratio, ratioMissing: dates.size - ratio.length, ratioCollectedAt, through };
  }
  const [totals, foreign, vkospi] = await Promise.all([
    available(derivativeTotals(from, through)), available(foreignFutures(from, through)), available(volatility(dateBefore(through, 400), through)),
  ]);
  const ratioTimestamps: string[] = [];
  const { ratio, ratioMissing } = await collectPutCallSeries(totals.value ?? [], async day => {
    const { value, collectedAt } = await putCall(day.date, String(day.optionVolume));
    if (value) ratioTimestamps.push(collectedAt);
    return value;
  });
  return { totals, foreign, vkospi, ratio, ratioMissing, ratioCollectedAt: latestDataTime(ratioTimestamps), through };
}
