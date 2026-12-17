import { publicDataHeaders } from "@/lib/public-data-headers";
import { nextFearGreedRefresh } from "@/lib/sources/fear-greed";
import { loadDailyFearGreed } from "@/lib/sources/fear-greed-daily";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const started = Date.now();
    const board = await loadDailyFearGreed();
    const ttl = Math.min(300, (nextFearGreedRefresh(new Date(started)) - started) / 1000);
    return Response.json(board, { headers: publicDataHeaders(board.snapshot && !board.stale ? ttl : 0, started) });
  } catch {
    return Response.json({ error: "공포·탐욕 지수를 불러오지 못했습니다." }, { status: 500 });
  }
}
