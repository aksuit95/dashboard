import { loadChangeBoard } from "@/lib/stock-changes/board";
import { loadWatchlistView } from "@/lib/stock-changes/publication";
import { holdingCodes, holdingsRisk, rankRecommendations } from "@/lib/stock-changes/recommendations";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const { closes, ...publicBoard } = await loadChangeBoard();
  const params = new URL(request.url).searchParams;
  const requested = Number(params.get("limit") ?? 30);
  const limit = Number.isSafeInteger(requested) && requested > 0 ? Math.min(200, requested) : 30;
  const ranked = rankRecommendations(publicBoard.rows, publicBoard.date);
  const watchlist = await loadWatchlistView({ ...publicBoard, closes }, ranked);
  const holdings = holdingCodes(params.get("holdings") ?? "");
  const risk = holdingsRisk(ranked.sell, new Set(holdings));
  const recommendations = { buy: watchlist.pending?.rows ?? [], sell: risk };
  return Response.json({ ...publicBoard, total: publicBoard.rows.length, rows: publicBoard.rows.slice(0, limit), recommendations, watchlist,
    holdingsRisk: { rows: risk, unverified: holdings.filter(code => closes.get(code)?.change == null) } }, {
    status: publicBoard.error ? 503 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}
