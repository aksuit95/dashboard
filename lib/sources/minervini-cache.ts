import { unstable_cache } from "next/cache";
import { krxCloseTime } from "@/config/market-calendar";
import { type MinerviniUniverse } from "@/config/minervini";
import { getDb } from "@/lib/db/client";
import { reviewedCloseSession as minerviniSession } from "@/lib/market/reviewed-close-session";
import { loadMinervini, readMinervini, saveMinervini, type MinerviniBoard } from "@/lib/sources/minervini-daily";
import { minerviniSnapshotVersion } from "@/lib/sources/minervini";
import { createDailyCollection } from "./daily-collection";

const cachedDaily = unstable_cache(async (_session: string, universe: MinerviniUniverse) => {
  const board = await loadMinervini(getDb(), new Date(), fetch, universe);
  if (board.stale || !board.snapshot || board.snapshot.asOf !== _session) throw new Error(board.error ?? "종가 미반영");
  return board;
}, ["kr-minervini-krx-1530", String(minerviniSnapshotVersion)], { revalidate: false });

const refreshDaily = createDailyCollection<MinerviniBoard>();
export async function loadDailyMinervini(universe: MinerviniUniverse = "kospi200"): Promise<MinerviniBoard> {
  let session: string;
  try { session = minerviniSession(); }
  catch (error) { return { snapshot: readMinervini(getDb(), universe), stale: true, expectedDate: null, error: (error as Error).message }; }
  if (krxCloseTime(session) !== "15:30") return { snapshot: null, stale: true, expectedDate: session, error: `${session} KRX 15:30 종가 결측` };
  return refreshDaily({
    universe,
    session,
    async load() {
      const board = await cachedDaily(session, universe);
      if (board.snapshot) saveMinervini(getDb(), board.snapshot, universe);
      return board;
    },
    onError(error) {
      const saved = readMinervini(getDb(), universe);
      const snapshot = saved && saved.asOf <= session ? saved : null;
      return { snapshot, stale: true, expectedDate: session, error: error instanceof Error ? error.message : "수집 실패 · 잠시 후 재시도" };
    },
  });
}
