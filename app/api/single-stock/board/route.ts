import { publicDataHeaders } from "@/lib/public-data-headers";
import { loadSingleStockBoard } from "@/lib/sources/single-stock";

export const dynamic = "force-dynamic";

export async function GET() {
  const started = Date.now();
  try {
    const board = await loadSingleStockBoard();
    const available = board.names.some(item => item.price != null);
    return Response.json(board, { headers: publicDataHeaders(available ? 60 : 0, started) });
  } catch {
    return Response.json({ error: "시세를 불러오지 못했습니다." }, { status: 500 });
  }
}
