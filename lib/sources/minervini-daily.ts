import type { AppDatabase } from "@/lib/db/client";
import { krxCloseTime } from "@/config/market-calendar";
import { minerviniUniverses, type MinerviniUniverse } from "@/config/minervini";
import { reviewedCloseSession as minerviniSession } from "@/lib/market/reviewed-close-session";
import { fetchMinerviniSnapshot, minerviniSnapshotVersion, type MinerviniSnapshot } from "@/lib/sources/minervini";
import { createDailyCollection } from "./daily-collection";

export type MinerviniBoard = { snapshot: MinerviniSnapshot | null; stale: boolean; error: string | null; expectedDate: string | null };
function ensureTable(db: AppDatabase, universe: MinerviniUniverse) {
  const table = minerviniUniverses[universe].table;
  db.exec(`CREATE TABLE IF NOT EXISTS ${table} (as_of TEXT PRIMARY KEY, payload TEXT NOT NULL)`);
  return table;
}
export function readMinervini(db: AppDatabase, universe: MinerviniUniverse = "kospi200"): MinerviniSnapshot | null {
  const table = ensureTable(db, universe);
  const row = db.prepare(`SELECT payload FROM ${table} ORDER BY as_of DESC LIMIT 1`).get() as { payload: string } | undefined;
  const snapshot = row ? JSON.parse(row.payload) as MinerviniSnapshot : null;
  return snapshot?.priceBasis === "KRX_REGULAR_CLOSE" && snapshot.version === minerviniSnapshotVersion && krxCloseTime(snapshot.asOf) === "15:30" ? snapshot : null;
}
export function saveMinervini(db: AppDatabase, snapshot: MinerviniSnapshot, universe: MinerviniUniverse = "kospi200") {
  if (snapshot.universe && snapshot.universe !== universe) throw new Error("분석 유니버스 불일치");
  const table = ensureTable(db, universe);
  db.prepare(`INSERT OR REPLACE INTO ${table}(as_of,payload) VALUES (?,?)`).run(snapshot.asOf, JSON.stringify(snapshot));
}
const collections = new WeakMap<AppDatabase, ReturnType<typeof createDailyCollection<MinerviniBoard>>>();

export async function loadMinervini(db: AppDatabase, now = new Date(), fetchImpl: typeof fetch = fetch, universe: MinerviniUniverse = "kospi200"): Promise<MinerviniBoard> {
  let expectedDate: string;
  try { expectedDate = minerviniSession(now); }
  catch (error) { return { snapshot: readMinervini(db, universe), stale: true, expectedDate: null, error: (error as Error).message }; }
  if (krxCloseTime(expectedDate) !== "15:30") return { snapshot: null, stale: true, expectedDate, error: expectedDate + " KRX 15:30 종가 결측" };
  const saved = readMinervini(db, universe);
  if (saved?.asOf === expectedDate) return { snapshot: saved, stale: false, expectedDate, error: null };

  let refresh = collections.get(db);
  if (!refresh) {
    refresh = createDailyCollection<MinerviniBoard>();
    collections.set(db, refresh);
  }
  return refresh({
    universe,
    session: expectedDate,
    now: () => now.getTime(),
    async load() {
      const snapshot = await fetchMinerviniSnapshot(expectedDate, fetchImpl, now, universe);
      saveMinervini(db, snapshot, universe);
      return { snapshot, stale: false, expectedDate, error: null };
    },
    onError(error) {
      const snapshot = saved && saved.asOf <= expectedDate ? saved : null;
      return { snapshot, stale: true, expectedDate, error: error instanceof Error ? error.message : "미너비니 수집 실패" };
    },
  });
}
