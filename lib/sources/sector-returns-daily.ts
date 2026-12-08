import { krxCloseTime } from "@/config/market-calendar";
import type { AppDatabase } from "@/lib/db/client";
import type { MinerviniUniverse } from "@/config/minervini";
import { reviewedCloseSession as minerviniSession } from "@/lib/market/reviewed-close-session";
import { fetchSectorSnapshot, sectorSnapshotVersion, type SectorSnapshot } from "./sector-returns";
import { createDailyCollection } from "./daily-collection";

export type SectorBoard = { snapshot: SectorSnapshot | null; indexDaily?: import("./sector-index").IndexDaily | null; marketCaps?: Record<string, number>; stale: boolean; expectedDate: string | null; error: string | null; requestedDate?: string; latestDate?: string; earliestDate?: string };
function ensureTable(db: AppDatabase) {
  db.exec("CREATE TABLE IF NOT EXISTS sector_return_snapshots (universe TEXT NOT NULL, as_of TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (universe, as_of))");
}
export function readSectors(db: AppDatabase, universe: MinerviniUniverse, asOf?: string): SectorSnapshot | null {
  ensureTable(db);
  const row = (asOf
    ? db.prepare("SELECT payload FROM sector_return_snapshots WHERE universe = ? AND as_of = ?").get(universe, asOf)
    : db.prepare("SELECT payload FROM sector_return_snapshots WHERE universe = ? ORDER BY as_of DESC LIMIT 1").get(universe)) as { payload: string } | undefined;
  const snapshot = row ? JSON.parse(row.payload) as SectorSnapshot : null;
  return snapshot?.priceBasis === "KRX_REGULAR_CLOSE" && snapshot.version === sectorSnapshotVersion ? snapshot : null;
}
export function saveSectors(db: AppDatabase, snapshot: SectorSnapshot) {
  ensureTable(db);
  db.prepare("INSERT OR REPLACE INTO sector_return_snapshots(universe, as_of, payload) VALUES (?, ?, ?)").run(snapshot.universe, snapshot.asOf, JSON.stringify(snapshot));
}

/** Historical requests never fall back to a different day's snapshot. */
export async function loadSectorsAtDate(db: AppDatabase, asOf: string, universe: MinerviniUniverse, fetchImpl: typeof fetch = fetch, now = new Date()): Promise<SectorBoard> {
  const saved = readSectors(db, universe, asOf);
  if (saved?.version === sectorSnapshotVersion) return { snapshot: saved, stale: false, expectedDate: asOf, error: null };
  try {
    const snapshot = await fetchSectorSnapshot(asOf, universe, fetchImpl, now);
    saveSectors(db, snapshot);
    return { snapshot, stale: false, expectedDate: asOf, error: null };
  } catch (error) {
    return { snapshot: saved, stale: true, expectedDate: asOf, error: error instanceof Error ? error.message : "과거 등락률 수집 실패" };
  }
}
const collections = new WeakMap<AppDatabase, ReturnType<typeof createDailyCollection<SectorBoard>>>();

export async function loadSectors(db: AppDatabase, now = new Date(), fetchImpl: typeof fetch = fetch, universe: MinerviniUniverse = "kospi200"): Promise<SectorBoard> {
  let expectedDate: string;
  try { expectedDate = minerviniSession(now); }
  catch (error) { return { snapshot: readSectors(db, universe), stale: true, expectedDate: null, error: (error as Error).message }; }
  if (krxCloseTime(expectedDate) !== "15:30") return { snapshot: null, stale: true, expectedDate, error: expectedDate + " KRX 15:30 종가 결측" };
  const saved = readSectors(db, universe);
  if (saved?.asOf === expectedDate) return { snapshot: saved, stale: false, expectedDate, error: null };

  let refresh = collections.get(db);
  if (!refresh) {
    refresh = createDailyCollection<SectorBoard>();
    collections.set(db, refresh);
  }
  return refresh({
    universe,
    session: expectedDate,
    now: () => now.getTime(),
    async load() {
      const snapshot = await fetchSectorSnapshot(expectedDate, universe, fetchImpl, now);
      saveSectors(db, snapshot);
      return { snapshot, stale: false, expectedDate, error: null };
    },
    onError(error) {
      const snapshot = saved && saved.asOf <= expectedDate ? saved : null;
      return { snapshot, stale: true, expectedDate, error: error instanceof Error ? error.message : "섹터 등락률 수집 실패" };
    },
  });
}
