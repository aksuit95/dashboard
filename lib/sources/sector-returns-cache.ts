import { krxCloseTime } from "@/config/market-calendar";
import { unstable_cache } from "next/cache";
import type { MinerviniUniverse } from "@/config/minervini";
import { getDb } from "@/lib/db/client";
import { reviewedCloseSession as minerviniSession } from "@/lib/market/reviewed-close-session";
import { loadSectors, loadSectorsAtDate, readSectors, saveSectors, type SectorBoard } from "./sector-returns-daily";
import { sectorSnapshotVersion } from "./sector-returns";
import { createDailyCollection } from "./daily-collection";

const cached = unstable_cache(async (session: string, universe: MinerviniUniverse) => {
  const board = await loadSectors(getDb(), new Date(), fetch, universe);
  if (board.stale || !board.snapshot || board.snapshot.asOf !== session) throw new Error(board.error ?? "종가 미반영");
  return board;
}, ["sector-returns", String(sectorSnapshotVersion)], { revalidate: false });
const cachedHistory = unstable_cache(async (session: string, universe: MinerviniUniverse) => {
  const board = await loadSectorsAtDate(getDb(), session, universe);
  if (board.stale || !board.snapshot) throw new Error(board.error ?? "과거 종가 미반영");
  return board;
}, ["sector-returns-history", String(sectorSnapshotVersion)], { revalidate: false });
const historicalActive = new Map<string, Promise<SectorBoard>>();
export async function loadHistoricalSectors(universe: MinerviniUniverse, session: string): Promise<SectorBoard> {
  const key = `${universe}:${session}`;
  const pending = historicalActive.get(key);
  if (pending) return pending;
  const promise = (async (): Promise<SectorBoard> => {
    try {
      const board = await cachedHistory(session, universe);
      if (board.snapshot) saveSectors(getDb(), board.snapshot);
      return board;
    } catch (error) {
      return { snapshot: readSectors(getDb(), universe, session), stale: true, expectedDate: session, error: error instanceof Error ? error.message : "과거 등락률 수집 실패" };
    } finally { historicalActive.delete(key); }
  })();
  historicalActive.set(key, promise);
  return promise;
}
const refreshDaily = createDailyCollection<SectorBoard>();
export async function loadDailySectors(universe: MinerviniUniverse): Promise<SectorBoard> {
  let session: string;
  try { session = minerviniSession(); }
  catch (error) { return { snapshot: readSectors(getDb(), universe), stale: true, expectedDate: null, error: (error as Error).message }; }
  if (krxCloseTime(session) !== "15:30") return { snapshot: null, stale: true, expectedDate: session, error: session + " KRX 15:30 종가 결측" };
  return refreshDaily({
    universe,
    session,
    async load() {
      const board = await cached(session, universe);
      if (board.snapshot) saveSectors(getDb(), board.snapshot);
      return board;
    },
    onError(error) {
      const saved = readSectors(getDb(), universe);
      const snapshot = saved && saved.asOf <= session ? saved : null;
      return { snapshot, stale: true, expectedDate: session, error: error instanceof Error ? error.message : "수집 실패" };
    },
  });
}
