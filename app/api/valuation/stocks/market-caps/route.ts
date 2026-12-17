import { publicDataHeaders } from "@/lib/public-data-headers";
import { krxCloseTime } from "@/config/market-calendar";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { readMarketCaps } from "@/lib/valuation/market-caps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  const started = Date.now();
  try {
    const expected = reviewedCloseSession();
    if (krxCloseTime(expected) !== "15:30") return Response.json({ error: `${expected} KRX 15:30 종가는 결측입니다.` }, { status: 503 });
    const data = await readMarketCaps();
    if (!data || data.priceTime !== "15:30 KST" || krxCloseTime(data.asOf) !== "15:30") throw new Error("KRX 시총 저장 자료가 없습니다.");
    return Response.json(data, { headers: publicDataHeaders(300, started) });
  } catch {
    return Response.json({ error: "KRX 15:30 종가 기준 시가총액 저장 자료를 불러오지 못했습니다." }, { status: 503 });
  }
}
