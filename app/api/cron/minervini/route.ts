import { rejectUnauthorizedCron } from "@/lib/cron-auth";
import { loadDailyMinervini } from "@/lib/sources/minervini-cache";
import { minerviniUniverseIds } from "@/config/minervini";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
export async function GET(request: Request) {
  const unauthorized = rejectUnauthorizedCron(request);
  if (unauthorized) return unauthorized;
  const results = await Promise.all(minerviniUniverseIds.map(async universe => {
    const board = await loadDailyMinervini(universe);
    return { universe, ok: !board.stale, asOf: board.snapshot?.asOf ?? null, universeSize: board.snapshot?.universeSize ?? 0, error: board.error };
  }));
  const ok = results.every(result => result.ok);
  return Response.json({ ok, results, error: results.find(result => !result.ok)?.error ?? null }, { status: ok ? 200 : 503 });
}
