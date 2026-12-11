import { investorSignals, lendingSignals, shortSignals, type SignalScope } from "./flows";
import { recentSessions } from "./prices";
import { percent, type RankedStock, type Signal } from "./rank";
import type { ScoreDay } from "./recommendations";

type PositioningSource = "flow" | "short" | "lending";
type PositioningUpdate = {
  source: PositioningSource;
  covered: ReadonlySet<string>;
  signals: ReadonlyMap<string, Signal[]>;
};

export function applyPositioningUpdates(day: ScoreDay, previous: ScoreDay | undefined, updates: PositioningUpdate[], now: Date): ScoreDay {
  const coverage = { ...day.coverage };
  const rows = new Map(day.rows.map(row => [row.code, row]));
  const priorRows = new Map(previous?.rows.map(row => [row.code, row]));
  let changed = false;

  for (const { source, covered, signals } of updates) {
    const known = coverage[source] ?? [];
    const combined = [...new Set([...known, ...covered])];
    if (combined.length > known.length) {
      coverage[source] = combined;
      changed = true;
    }

    for (const code of covered) {
      const pair = day.prices[code];
      if (!pair) continue;
      const next = signals.get(code) ?? [];
      const existing = rows.get(code);
      // A code with only one signal group cannot qualify on its own. Prior
      // metadata still lets us keep its score for the two-day comparison.
      const prior = priorRows.get(code);
      const row: RankedStock | undefined = existing ?? (prior && next.length ? {
        code, name: prior.name, market: prior.market, sector: prior.sector, close: pair[1],
        change: percent(pair[1], pair[0]), benchmark: null, rank: 0, score: 0, groupCount: 0, signals: [],
      } : undefined);
      if (!row || row.close !== pair[1]) continue;
      const old = row.signals.filter(signal => signal.scoreSource === source && signal.date === day.date);
      if (JSON.stringify(old) === JSON.stringify(next)) continue;
      const other = row.signals.filter(signal => signal.scoreSource !== source || signal.date !== day.date);
      if (other.length || next.length) rows.set(code, { ...row, signals: [...other, ...next] });
      else rows.delete(code);
      changed = true;
    }
  }
  return changed ? { ...day, capturedAt: now.toISOString(), coverage, rows: [...rows.values()] } : day;
}

export async function refreshPublishedPositioning(day: ScoreDay, previous: ScoreDay | undefined, now: Date) {
  const dates = recentSessions(day.date, 3);
  if (dates[1] !== day.previous) return day;

  async function read(source: PositioningSource, reader: (scope: SignalScope) => Promise<unknown>): Promise<PositioningUpdate> {
    const covered = new Set<string>();
    const signals = new Map<string, Signal[]>();
    await reader({
      date: day.date, dates, now, covered: code => covered.add(code),
      add: (code, signal) => {
        if (signal.date !== day.date) return;
        const rows = signals.get(code) ?? [];
        if (!signals.has(code)) signals.set(code, rows);
        rows.push({ ...signal, scoreSource: source });
      },
    });
    return { source, covered, signals };
  }
  const updates = await Promise.all([read("flow", investorSignals), read("short", shortSignals), read("lending", lendingSignals)]);
  return applyPositioningUpdates(day, previous, updates, now);
}
