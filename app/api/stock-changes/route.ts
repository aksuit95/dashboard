import { loadChangeBoard } from "@/lib/stock-changes/board";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const board = await loadChangeBoard();
  const requested = Number(new URL(request.url).searchParams.get("limit") ?? 30);
  const limit = Number.isSafeInteger(requested) && requested > 0 ? Math.min(200, requested) : 30;
  return Response.json({ ...board, total: board.rows.length, rows: board.rows.slice(0, limit) }, {
    status: board.error ? 503 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}
