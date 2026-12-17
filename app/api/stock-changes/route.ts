import { publicDataHeaders } from "@/lib/public-data-headers";
import { loadChangeView } from "@/lib/stock-changes/view";
import { shortlistRecommendations } from "@/lib/stock-changes/recommendations";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const requested = Number(params.get("limit") ?? 30);
  const limit = Number.isSafeInteger(requested) && requested > 0 ? Math.min(200, requested) : 30;
  const period = params.get("period") === "5" ? "5" : "1";
  const { board, comparison: scores, context } = await loadChangeView(period);
  const { closes, coverage, trends, ...publicBoard } = board;
  const { recommendations: ranked, ...comparison } = scores;
  const onlyConfirmed = params.get("trend") === "confirmed";
  const recommendations = { buy: shortlistRecommendations(ranked.buy, onlyConfirmed), sell: shortlistRecommendations(ranked.sell, onlyConfirmed) };
  return Response.json({ ...publicBoard, total: publicBoard.rows.length, rows: publicBoard.rows.slice(0, limit), context, period, recommendations, comparison }, {
    status: publicBoard.error ? 503 : 200,
    headers: publicDataHeaders(publicBoard.error ? 0 : 60, Date.parse(board.generatedAt)),
  });
}
