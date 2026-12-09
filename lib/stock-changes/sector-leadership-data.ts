import { readFileSync } from "node:fs";
import { KR_UNCONFIRMED, krxCloseTime } from "@/config/market-calendar";
import { minerviniUniverseIds } from "@/config/minervini";
import { sectorNames } from "@/config/sectors";
import { shiftDate } from "@/lib/market/market-hours";
import type { SectorPublication } from "@/lib/sources/sector-publication";
import { closingActivity } from "./closing-activity";
import { codePattern, positive } from "./rank";
import type { ScoreDay, rankScoreChanges } from "./recommendations";
import { rankLeadingSectors, type SectorLeadership } from "./sector-leadership";

function weeklyTurnoverBackfill(day: ScoreDay, now: Date) {
  try {
    const data = JSON.parse(readFileSync("data/stock-changes/sector-turnover-backfill.json", "utf8"));
    const collectedAt = Date.parse(data.collectedAt);
    if (data.version !== 1 || data.exchange !== "KRX" || data.priceTime !== "15:30 KST" || data.source !== "KRX_OPEN_API" ||
        day.date !== data.date || !(collectedAt >= Date.parse(`${day.date}T15:30:00+09:00`) && collectedAt <= now.getTime())) return [];
    return Object.entries(data.rows as Record<string, [number, number]>).flatMap(([code, row]) =>
      codePattern.test(code) && Array.isArray(row) && positive(row[0]) && positive(row[1]) && row[0] === day.prices[code]?.[1]
        ? [[code, { price: row[0], turnover: row[1] }] as const] : []);
  } catch { return []; }
}

export function calculateSectorLeadership(
  publication: SectorPublication | null, current: ScoreDay, previous: ScoreDay,
  ranked: ReturnType<typeof rankScoreChanges>, now: Date,
  spanCloses?: (code: string) => boolean,
): SectorLeadership | null {
  if (!publication || [current.date, previous.date].some(date => krxCloseTime(date) !== "15:30" || KR_UNCONFIRMED[date])) return null;
  const classifications: SectorLeadership["classifications"] = { kospi200: "", kosdaq150: "" };
  const members: Parameters<typeof rankLeadingSectors>[0] = [];
  const earliest = shiftDate(current.date, -30);
  for (const universe of minerviniUniverseIds) {
    const snapshots = publication.snapshots[universe];
    const date = Object.keys(snapshots).sort().findLast(day => day >= earliest && day <= current.date &&
      Date.parse(snapshots[day].fetchedAt) <= now.getTime());
    if (!date) return null;
    classifications[universe] = date;
    for (const { code, sector, tradable } of snapshots[date].rows) {
      if (tradable !== false && codePattern.test(code) && sectorNames.includes(sector)) members.push({ code, universe, sector });
    }
  }
  if (new Set(members.map(row => row.code)).size !== members.length) return null;
  const trades = (day: ScoreDay) => new Map<string, { price: number; turnover: number }>(
    closingActivity(day.date, day.previous ?? undefined, now)?.stocks.map(row => [row.code, row]),
  );
  const prior = trades(previous);
  if (spanCloses) for (const [code, row] of weeklyTurnoverBackfill(previous, now)) {
    if (!prior.has(code)) prior.set(code, row);
  }
  const result = rankLeadingSectors(members, current, previous, ranked, trades(current), prior, spanCloses);
  return result && { ...result, date: current.date, previous: previous.date, classifications };
}
