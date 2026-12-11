import { localDate } from "@/lib/market/market-hours";
import { minerviniUniverseIds, type MinerviniUniverse } from "@/config/minervini";
import type { AppDatabase } from "@/lib/db/client";
import { reviewedCloseSession as minerviniSession } from "@/lib/market/reviewed-close-session";
import { loadInvestorBoard, type InvestorBoard } from "./investor-flow";
import { collectInvestorToss, refreshInvestorTurnover } from "./investor-flow-toss";

export function initInvestorDaily(db: AppDatabase) {
  db.exec(`CREATE TABLE IF NOT EXISTS investor_flow_daily_runs (
    as_of TEXT PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT, error TEXT
  );
  CREATE TABLE IF NOT EXISTS investor_flow_daily_snapshots (
    as_of TEXT NOT NULL, universe TEXT NOT NULL, view TEXT NOT NULL,
    board TEXT NOT NULL, toss TEXT, error TEXT,
    PRIMARY KEY (as_of, universe, view)
  )`);
}

export function readInvestorDaily(db: AppDatabase, universe: MinerviniUniverse, view: InvestorBoard["view"], now = new Date(), date?: string) {
  initInvestorDaily(db);
  const expected = minerviniSession(now);
  const row = db.prepare(`SELECT board, toss, error FROM investor_flow_daily_snapshots
    WHERE universe = ? AND view = ? AND as_of <= ? ${date ? "AND as_of = ?" : ""}
    ORDER BY as_of DESC LIMIT 1`).get(...[universe, view, expected, ...(date ? [date] : [])]) as { board: string; toss: string | null; error: string | null } | undefined;
  if (!row) throw new Error("저장된 수급 자료가 없습니다. 거래일 16:00 KST 예약 수집 후 제공됩니다.");
  return { board: JSON.parse(row.board) as InvestorBoard, toss: row.toss ? JSON.parse(row.toss) : null, error: row.error, expected };
}

/** Scheduled recovery retries incomplete tabs and checks market turnover separately. */
export async function collectInvestorDaily(db: AppDatabase, now = new Date(), retryFailed = false, recoverPreviousSession = false) {
  initInvestorDaily(db);
  const asOf = minerviniSession(now);
  const today = localDate(now.getTime());
  if (asOf !== today && !recoverPreviousSession) return { ok: true, skipped: true, asOf };
  // A completed top-ten run needs one more claim for the new stock scope on the same date.
  db.prepare(`DELETE FROM investor_flow_daily_runs
    WHERE as_of = ? AND finished_at IS NOT NULL AND ((? AND (error IS NOT NULL OR EXISTS (
      SELECT 1 FROM investor_flow_daily_snapshots WHERE as_of = ? AND view = 'index'
        AND json_extract(toss, '$.turnoverError') IS NOT NULL
    ))) OR EXISTS (
      SELECT 1 FROM investor_flow_daily_snapshots WHERE as_of = ? AND view = 'stocks'
        AND json_extract(toss, '$.membershipBasis') = 'MARKET_CAP_AS_OF'
    ))`).run(asOf, Number(retryFailed), asOf, asOf);
  const claim = db.prepare("INSERT OR IGNORE INTO investor_flow_daily_runs(as_of, started_at) VALUES (?, ?)").run(asOf, now.toISOString());
  if (!claim.changes) {
    const run = db.prepare("SELECT error FROM investor_flow_daily_runs WHERE as_of = ?").get(asOf) as { error: string | null };
    return { ok: !run.error, skipped: true, asOf, error: run.error };
  }
  const errors: string[] = [];
  try {
    for (const universe of minerviniUniverseIds) {
      for (const view of ["index", "stocks"] as const) {
        try {
          const saved = db.prepare(`SELECT board, toss, error, json_extract(toss, '$.membershipBasis') AS membership_basis,
              json_extract(toss, '$.turnoverError') AS turnover_error
            FROM investor_flow_daily_snapshots WHERE as_of = ? AND universe = ? AND view = ?`)
            .get(asOf, universe, view) as { board: string; toss: string | null; error: string | null; membership_basis: string | null; turnover_error: string | null } | undefined;
          if (saved?.toss && !saved.error && saved.membership_basis !== "MARKET_CAP_AS_OF") {
            if (retryFailed && view === "index" && saved.turnover_error) {
              const data = await refreshInvestorTurnover(JSON.parse(saved.toss), JSON.parse(saved.board));
              if (data.turnoverError) console.warn(`${asOf} ${universe}: ${data.turnoverError}`);
              db.prepare("UPDATE investor_flow_daily_snapshots SET toss = ? WHERE as_of = ? AND universe = ? AND view = ?")
                .run(JSON.stringify(data), asOf, universe, view);
            }
            continue;
          }
          const board = await loadInvestorBoard(db, universe, view, now);
          let toss: Awaited<ReturnType<typeof collectInvestorToss>> | null = null;
          let error: string | null = null;
          try { toss = await collectInvestorToss(db, universe, view, board); }
          catch (e) { error = e instanceof Error ? e.message : "수급 수집 실패"; }
          const missing = toss && "rows" in toss ? toss.rows.filter(row => row.error).length : 0;
          const problems = [board.equityError, error, toss && "priceError" in toss ? toss.priceError : null,
            toss && "rows" in toss && missing ? `구성종목 수급 ${missing}/${toss.rows.length}개 결측` : null];
          if (toss && "points" in toss && toss.points.at(-1)?.date !== asOf) problems.push(`${asOf} 시장 수급 미발표`);
          error = problems.filter(Boolean).join(" · ") || null;
          db.prepare("INSERT OR REPLACE INTO investor_flow_daily_snapshots(as_of, universe, view, board, toss, error) VALUES (?, ?, ?, ?, ?, ?)")
            .run(asOf, universe, view, JSON.stringify(board), toss ? JSON.stringify(toss) : null, error);
          if (error) errors.push(`${universe}:${view}: ${error}`);
        } catch (e) { errors.push(`${universe}:${view}: ${e instanceof Error ? e.message : "수집 실패"}`); }
      }
    }
  } finally {
    db.prepare("UPDATE investor_flow_daily_runs SET finished_at = ?, error = ? WHERE as_of = ?")
      .run(new Date().toISOString(), errors.join(" · ") || null, asOf);
  }
  return { ok: !errors.length, skipped: false, asOf, error: errors.join(" · ") || null };
}
