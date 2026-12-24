import { loadMarketBoard, loadMarketLiveGlobalQuotes } from "@/lib/sources/futures-board";

export const dynamic = "force-dynamic";

// Coalesce only overlapping requests for the same view. Never retain a settled quote.
function sharePending<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return () => pending ??= load().finally(() => { pending = undefined; });
}

const compactBoard = sharePending(() => loadMarketLiveGlobalQuotes());
const fullBoard = sharePending(() => loadMarketBoard());

export async function GET(request: Request) {
  try {
    const compact = new URL(request.url).searchParams.get("view") === "market-live";
    const board = compact ? await compactBoard() : await fullBoard();
    return Response.json(board, { headers: { "Cache-Control": "public, s-maxage=60" } });
  } catch {
    return Response.json({ error: "시세를 불러오지 못했습니다." }, { status: 500 });
  }
}
