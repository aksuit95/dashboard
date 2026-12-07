import { usCloseDate, usRegularCloseAt } from "@/lib/market/daily-close";
import { readLiquidityPublication } from "@/lib/sources/market-liquidity-publication";
import { readProxyPublication } from "@/lib/sources/proxy-publication";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { disclosureSignals, estimatesSignals, financialSignals } from "./company";
import { etfSignals, investorSignals, lendingSignals, observed, readJson, shortSignals, technicalSignals, type SignalScope } from "./flows";
import { loadPrices, type SavedPricePairs, type SourceStatus } from "./prices";
import { radarTrend, type RadarTrend } from "./minervini";
import { codePattern, percent, positive, priceChange, rankStocks, sign, signed, type RankedStock, type ScoreSource, type Signal } from "./rank";

export type MarketContext = { label: string; value: string; date: string; basis: string; href: string };
export type ChangeBoard = {
  date: string | null; previous: string | null; generatedAt: string; priceTime: "15:30 KST"; exchange: "KRX";
  universe: number; verified: number; rows: RankedStock[]; sources: SourceStatus[]; context: MarketContext[]; error: string | null;
  closes: Map<string, { close?: number; previous?: number; change: number | null }>;
  coverage: { flow: string[]; short: string[]; lending: string[]; activity: string[] };
  trends: Record<string, RadarTrend>;
};

export async function marketContext({ now, date, dates, add }: SignalScope) {
  const [proxy, liquidity, sox, soxMeta] = await Promise.all([
    readProxyPublication().catch(() => null),
    readLiquidityPublication().catch(() => null),
    readJson<{ date: string; value: number }[]>("public/data/market-indicators-live/sox.json"),
    readJson<{ status: string; source: string; basis: string; asOf: string; fetchedAt: string }>("public/data/market-indicators-live/sox.meta.json"),
  ]);
  const context: MarketContext[] = [];
  const sources: SourceStatus[] = [];
  const usDate = usCloseDate(now), lastUsDate = usCloseDate(new Date(usRegularCloseAt(usDate) - 1));
  const usBasis = "미국 정규장 종가 · 뉴욕 거래일";
  const priorSox = sox?.find(row => row.date === lastUsDate);
  const currentSox = soxMeta?.asOf === usDate && soxMeta.source === "Yahoo Finance ^SOX" && soxMeta.basis === `${usBasis} (ET)` &&
    observed(soxMeta.fetchedAt, now) && soxMeta.status === "ok" ? sox?.find(row => row.date === usDate) : null;
  if (currentSox && priorSox && positive(currentSox.value) && positive(priorSox.value)) {
    context.push({ label: "필라델피아 반도체지수", value: signed(percent(currentSox.value, priorSox.value)), date: usDate, basis: usBasis, href: "/risk" });
  }
  sources.push({ name: "미국 반도체지수", href: "/risk", date: soxMeta?.asOf ?? null, state: currentSox ? "context" : "missing",
    detail: currentSox ? "해외 증시 맥락" : "최신 미국 정규장 비교 자료 없음" });
  const usClose = usRegularCloseAt(usDate);
  const hasProxy = Boolean(proxy && proxy.usAsOf === usDate && proxy.fxCloseAt &&
    Date.parse(proxy.fxCloseAt) === usClose && observed(proxy.usFetchedAt, now));
  if (proxy && hasProxy) {
    const adr = proxy.adr.find(row => row.date === usDate)?.close, oldAdr = proxy.adr.find(row => row.date === lastUsDate)?.close;
    const fx = proxy.fx.find(row => row.date === usDate)?.close;
    // Legacy FX history may be a daily proxy. Use the verified same-session ADR returns alone.
    if (positive(adr) && positive(oldAdr)) {
      const move = percent(adr, oldAdr);
      context.push({ label: "SK하이닉스 ADR", value: signed(move), date: usDate, basis: usBasis, href: "/proxy" });
      if (usClose > Date.parse(`${date}T15:30:00+09:00`) && Math.abs(move) >= 3) {
        add("000660", { group: "overseas", scoreSource: "overseas", label: "SK하이닉스 ADR 변동", date: usDate, observedAt: proxy.usFetchedAt,
          detail: `미국 정규장 종가 ${signed(move)} (ET)`, direction: sign(move), points: Math.min(10, 5 + Math.abs(move)), href: "/proxy" });
      }
    }
    if (positive(fx)) {
      context.push({ label: "미국장 마감 원·달러", value: `${fx.toLocaleString("ko-KR", { maximumFractionDigits: 2 })}원`, date: usDate, basis: "미국 증시 마감 시각의 환율", href: "/proxy" });
    }
  }
  sources.push({ name: "ADR·환율 프록시", href: "/proxy", date: proxy?.usAsOf ?? null, state: hasProxy ? "used" : "missing",
    detail: hasProxy ? "미국 정규장 기준 · 직접 연결된 종목에 적용" : "최신 미국 정규장 ADR 자료 없음" });
  for (const market of ["KOSPI", "KOSDAQ"] as const) {
    const current = liquidity?.[market].value.find(row => row.date === date);
    const previous = liquidity?.[market].value.find(row => row.date === dates[1]);
    if (current && previous && positive(current.close) && positive(previous.close)) {
      context.push({ label: market, value: signed(percent(current.close, previous.close)), date, href: "/market-liquidity", basis: "KRX 정규장 15:30 KST" });
    }
  }
  const deposits = liquidity?.balance.value.filter(row => row.date <= date).at(-1);
  const loans = liquidity?.loans.value.filter(row => row.date <= date).at(-1);
  if (deposits && positive(deposits.deposits)) context.push({ label: "투자자예탁금", value: `${(deposits.deposits / 1e12).toFixed(1)}조원`,
    date: deposits.date, basis: "금투협 원본 기준일", href: "/market-liquidity" });
  if (loans && positive(loans.total)) context.push({ label: "신용융자 잔고", value: `${(loans.total / 1e12).toFixed(1)}조원`,
    date: loans.date, basis: "금투협 원본 기준일", href: "/market-liquidity" });
  sources.push({ name: "시장 유동성", href: "/market-liquidity", date: deposits?.date ?? loans?.date ?? null,
    state: liquidity ? "context" : "missing", detail: liquidity ? "시장 지수·예탁금·신용융자는 종목 공통 배경" : "검증된 시장 유동성 자료 없음" });
  return { context, sources };
}

export async function loadChangeBoard(now = new Date(), savedPairs?: SavedPricePairs): Promise<ChangeBoard> {
  const common = { exchange: "KRX", priceTime: "15:30 KST", generatedAt: now.toISOString() } as const;
  const coverage: ChangeBoard["coverage"] = { flow: [], short: [], lending: [], activity: [] };
  let date: string;
  try { date = reviewedCloseSession(now, 0); }
  catch { return { ...common, date: null, previous: null, rows: [], sources: [], context: [], closes: new Map(), coverage, trends: {}, universe: 0, verified: 0,
    error: "거래 캘린더에서 최근 완료된 KRX 정규장을 확인할 수 없습니다." }; }
  const { stocks, dates, previous, sources, verified } = await loadPrices(date, now, savedPairs);
  // Each source writes independently so a corrupted source cannot leave partially added signals.
  const readers = [investorSignals, shortSignals, lendingSignals, etfSignals, technicalSignals, disclosureSignals, estimatesSignals, financialSignals, marketContext] as const;
  const coverageKeys = ["flow", "short", "lending"] as const;
  const settled = await Promise.allSettled(readers.map(async (reader, i) => {
    const signals: { code: string; signal: Signal }[] = [];
    const coverage = new Set<string>();
    const source: ScoreSource | undefined = i === 0 ? "flow" : undefined;
    const result = await reader({ date, dates, now, covered: code => coverage.add(code),
      add: (code, signal) => signals.push({ code, signal: source ? { ...signal, scoreSource: source } : signal }) });
    return { result, signals, coverage: [...coverage] };
  }));
  const labels = [
    ["투자자별 수급", "/investor-flow/kospi200"], ["공매도", "/short-selling"], ["대차잔고", "/short-selling"], ["ETF 편입", "/etf-holdings"], ["미너비니 기술적 분석", "/minervini"],
    ["DART 공시·시장경보", "/events?country=kr"], ["연간 컨센서스", "/valuation/stocks"], ["재무 공시", "/financials"], ["시장·해외 프록시", "/proxy"],
  ];
  const extra = new Map<string, Signal[]>();
  const context: MarketContext[] = [];
  let minerviniRows: Awaited<ReturnType<typeof technicalSignals>>["minerviniRows"] | undefined;
  for (const [i, item] of settled.entries()) {
    if (item.status === "rejected") {
      const [name, href] = labels[i];
      sources.push({ name, href, date: null, state: "missing", detail: "저장 자료를 읽거나 검증하지 못했습니다." });
      continue;
    }
    const { result, signals } = item.value;
    const key = coverageKeys[i];
    if (key) coverage[key] = item.value.coverage;
    if ("context" in result) {
      context.push(...result.context);
      sources.push(...result.sources);
    } else if ("minerviniRows" in result) {
      minerviniRows = result.minerviniRows;
      sources.push(result.source);
    } else if (Array.isArray(result)) sources.push(...result);
    else sources.push(result);
    for (const { code, signal } of signals) {
      if (!codePattern.test(code)) continue;
      const list = extra.get(code) ?? [];
      if (!extra.has(code)) extra.set(code, list);
      list.push(signal);
    }
  }
  const rows = rankStocks(stocks, date, extra).map(stock => {
    const match = minerviniRows?.get(stock.code);
    return match && match.close === stock.close ? { ...stock, minervini: match.evidence } : stock;
  });
  const closes = new Map(stocks.map(stock => [stock.code, { close: stock.close, previous: stock.previous, change: priceChange(stock) }]));
  coverage.activity = stocks.filter(stock => positive(stock.turnover) && (stock.priorTurnovers?.length ?? 0) >= 2).map(stock => stock.code);
  const trends: ChangeBoard["trends"] = {};
  for (const stock of stocks) {
    const trend = radarTrend(stock);
    if (trend) trends[stock.code] = trend;
  }
  return { ...common, date, previous, rows, sources, context, closes, coverage, trends, universe: stocks.length, verified,
    error: stocks.length ? null : "검증된 KRX 종목 목록이나 지수 구성 자료가 없습니다." };
}
