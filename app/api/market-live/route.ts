import type { MarketLiveResponse } from "@/lib/market/market-live";
import { marketLiveRefreshDelay } from "@/lib/market/market-live-refresh";
import { noStore, publicDataHeaders } from "@/lib/public-data-headers";
import { loadMarketLiveBoard } from "@/lib/sources/market-live";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (new URL(request.url).search) {
    return Response.json({ error: "장중 시세는 조회 옵션 없이 요청해 주세요." }, { status: 400, headers: noStore });
  }
  try {
    const board = await loadMarketLiveBoard();
    const { rotationStocks: _stocks, sectorStocks, closingSnapshot: _closing, ...result } = board;
    const response: MarketLiveResponse = { ...result, sectorStocks: sectorStocks ?? [] };
    const now = Date.now();
    const delay = marketLiveRefreshDelay(response, now);
    return Response.json(response, { headers: publicDataHeaders(Math.min(300, delay / 1000), now) });
  } catch {
    return Response.json({ error: "장중 시세를 불러오지 못했습니다." }, { status: 503, headers: noStore });
  }
}
