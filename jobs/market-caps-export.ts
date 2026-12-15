import { loadEnv } from "@/lib/env";
import { reviewedCloseSession as minerviniSession } from "@/lib/market/reviewed-close-session";
import { fetchValuationMarketCaps, marketCapsPath, readMarketCaps } from "@/lib/valuation/market-caps";
import { fetchNaverValuationMarketCaps } from "@/lib/valuation/naver-market-caps";
import { atomicJson } from "@/lib/atomic-json";
async function main() {
  loadEnv();
  const asOf = minerviniSession(), previous = await readMarketCaps();
  if (previous?.asOf === asOf && !process.argv.includes("--repair")) { console.log(`${asOf} 시총 저장 자료 유지`); return; }
  if (previous && previous.asOf > asOf) throw new Error("시총 기준일 역행");
  let data;
  try { data = await fetchNaverValuationMarketCaps(asOf); }
  catch (error) {
    console.warn("네이버 시총 확인 실패 · KRX 웹 통계로 재조회", (error as Error).message);
    try { data = await fetchValuationMarketCaps(asOf); }
    catch (webError) {
      if (asOf === new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date())) throw webError;
      console.warn("KRX 웹 통계 확인 실패 · 기준일 상장주식수로 재조회", (webError as Error).message);
      data = await fetchNaverValuationMarketCaps(asOf, true);
    }
  }
  if (previous?.asOf===asOf && Object.keys(previous.values).some(code=>previous.values[code] && !data.values[code])) {
    throw new Error("시총 재수집 중 기존 유효 종목이 누락되어 저장본을 유지합니다.");
  }
  await atomicJson(marketCapsPath, data);
  console.log(`${asOf} KRX 시총 ${Object.keys(data.values).length}종목 저장`);
}
main().catch(error => { console.error(error instanceof Error ? error.message : "시총 수집 실패"); process.exitCode = 1; });
