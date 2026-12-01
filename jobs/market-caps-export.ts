import { loadEnv } from "@/lib/env";
import { reviewedCloseSession as minerviniSession } from "@/lib/market/reviewed-close-session";
import { marketCapsPath, readMarketCaps } from "@/lib/valuation/market-caps";
import { fetchNaverValuationMarketCaps } from "@/lib/valuation/naver-market-caps";
import { atomicJson } from "@/lib/financials/source";
async function main() {
  loadEnv();
  const asOf = minerviniSession(), previous = await readMarketCaps();
  if (previous?.asOf === asOf) { console.log(`${asOf} 시총 저장 자료 유지`); return; }
  if (previous && previous.asOf > asOf) throw new Error("시총 기준일 역행");
  let data;
  try { data = await fetchNaverValuationMarketCaps(asOf); }
  catch (error) {
    if (asOf === new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date())) throw error;
    console.warn("당일 네이버 시총 응답 종료 · 기준일 상장주식수로 보완", (error as Error).message);
    data = await fetchNaverValuationMarketCaps(asOf, true);
  }
  await atomicJson(marketCapsPath, data);
  console.log(`${asOf} KRX 시총 ${Object.keys(data.values).length}종목 저장`);
}
main().catch(error => { console.error(error instanceof Error ? error.message : "시총 수집 실패"); process.exitCode = 1; });
