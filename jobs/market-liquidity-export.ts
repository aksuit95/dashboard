import fs from "node:fs/promises";
import path from "node:path";
import { krxCloseTime } from "@/config/market-calendar";
import { loadEnv } from "@/lib/env";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { dateBefore, type Dated } from "@/lib/sources/market-liquidity-kofia";
import { fetchNaverCashIndex } from "@/lib/sources/naver-cash-index";
import { collectDerivativeTotals, collectForeignFutures, collectPutCallSeries, collectVolatilityIndex } from "@/lib/sources/market-liquidity-krx";
import { liquidityPublicationPath, readBaseLiquidityPublication, validateLiquidityPublication, type LiquidityPublication, type PublishedSeries } from "@/lib/sources/market-liquidity-publication";
import { refreshKofiaPublication } from "./market-liquidity-kofia-export";

async function main() {
  const now = new Date();
  const kofiaOnly = process.argv.includes("--kofia-only");
  const krxOnly = process.argv.includes("--krx-only");
  if (kofiaOnly) {
    await refreshKofiaPublication(now, process.argv.includes("--retry-kofia"));
    return;
  }
  const previous = await readBaseLiquidityPublication();
  loadEnv();
  const kofia = krxOnly ? Promise.resolve(previous) : refreshKofiaPublication(now, false, previous);
  const cashSession = reviewedCloseSession(now, 0), derivativeSession = reviewedCloseSession(now, 160);

  async function refresh<T extends Dated>(name: string, collect: () => Promise<T[]>, saved?: PublishedSeries<T>): Promise<PublishedSeries<T>> {
    let failure: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const value = await collect();
        const latest = value.at(-1)?.date;
        if (!latest || (saved && latest < saved.value.at(-1)!.date)) throw new Error("최신 기준일 미확인");
        console.log(`${name}: ${latest} · ${value.length}건`);
        return saved && JSON.stringify(value) === JSON.stringify(saved.value) ? saved : { value, collectedAt: new Date().toISOString() };
      } catch (error) { failure = error; }
    }
    const reason = failure instanceof Error ? failure.message : "응답 오류";
    if (!saved) throw new Error(`${name} 초기 수집 실패 · ${reason}`);
    console.error(`${name} 갱신 실패 · ${reason} · 저장된 기준일 ${saved.value.at(-1)?.date} 유지`);
    process.exitCode = 1;
    return saved;
  }

  const cashFrom = dateBefore(cashSession, 400), derivativeFrom = dateBefore(derivativeSession, 95);
  async function cashIndex(market: "KOSPI" | "KOSDAQ") {
    const bars = await fetchNaverCashIndex(market, cashFrom, cashSession);
    const old = new Map((previous?.[market]?.value ?? []).map(row => [row.date, row]));
    return bars.filter(row => krxCloseTime(row.date) === "15:30").map(row => {
      const saved = old.get(row.date);
      // Volume/amount and capitalization are independent from the index close.
      return saved?.close === row.close ? saved : { date: row.date, close: row.close, turnover: null, marketCap: null };
    });
  }
  const krx = Promise.all([
    refresh("코스피", () => cashIndex("KOSPI"), previous?.KOSPI),
    refresh("코스닥", () => cashIndex("KOSDAQ"), previous?.KOSDAQ),
    refresh("선물 미결제약정", () => collectDerivativeTotals(derivativeFrom, derivativeSession), previous?.totals),
    refresh("선물 외국인 순매수", () => collectForeignFutures(derivativeFrom, derivativeSession), previous?.foreign),
    refresh("변동성지수", () => collectVolatilityIndex(dateBefore(derivativeSession, 400), derivativeSession), previous?.volatility),
  ]);
  const [collectedKofia, [KOSPI, KOSDAQ, totals, foreign, volatility]] = await Promise.all([kofia, krx]);
  const legacyKofia = previous ?? collectedKofia;
  if (!legacyKofia) throw new Error("초기 통합 스냅샷에는 금투협 자료가 필요합니다.");
  const { balance, loans, including, excluding, principal, nav } = legacyKofia;
  const putCall = await refresh("풋·콜 거래량 비율", async () => {
    const { ratio, ratioMissing } = await collectPutCallSeries(totals.value);
    if (ratioMissing) throw new Error(`거래량 대조 실패 ${ratioMissing}일`);
    return ratio;
  }, previous?.putCall);
  const data: LiquidityPublication = {
    version: 1, priceBasis: "KRX_REGULAR_CLOSE_1530", derivativeSession: "KRX_DAY",
    balance, loans, including, excluding, principal, nav, KOSPI, KOSDAQ, totals, foreign, volatility, putCall,
  };
  validateLiquidityPublication(data);
  const output = JSON.stringify(data) + "\n";
  if (previous && JSON.stringify(previous) === JSON.stringify(data)) return;
  const temporary = `${liquidityPublicationPath}.${process.pid}.tmp`;
  await fs.mkdir(path.dirname(liquidityPublicationPath), { recursive: true });
  try {
    await fs.writeFile(temporary, output, { flag: "wx" });
    await fs.rename(temporary, liquidityPublicationPath);
  } finally { await fs.unlink(temporary).catch(() => undefined); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
