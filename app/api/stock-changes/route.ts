import { loadChangeBoard } from "@/lib/stock-changes/board";
import { loadScoreChanges } from "@/lib/stock-changes/publication";
import { shortlistRecommendations } from "@/lib/stock-changes/recommendations";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const board = await loadChangeBoard();
  const { closes, coverage, trends, ...publicBoard } = board;
  const params = new URL(request.url).searchParams;
  const requested = Number(params.get("limit") ?? 30);
  const limit = Number.isSafeInteger(requested) && requested > 0 ? Math.min(200, requested) : 30;
  const period = params.get("period") === "5" ? "5" : "1";
  const { recommendations: ranked, ...comparison } = await loadScoreChanges(board, period);
  const onlyConfirmed = params.get("trend") === "confirmed";
  const recommendations = { buy: shortlistRecommendations(ranked.buy, onlyConfirmed), sell: shortlistRecommendations(ranked.sell, onlyConfirmed) };
  return Response.json({ ...publicBoard, total: publicBoard.rows.length, rows: publicBoard.rows.slice(0, limit), period, recommendations, comparison }, {
    status: publicBoard.error ? 503 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}
