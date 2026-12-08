import { KR_UNCONFIRMED, krxCloseTime } from "@/config/market-calendar";
import { minerviniUniverseIds } from "@/config/minervini";
import { sectorNames } from "@/config/sectors";
import { shiftDate } from "@/lib/market/market-hours";
import type { SectorPublication } from "@/lib/sources/sector-publication";
import { closingActivity } from "./closing-activity";
import { codePattern } from "./rank";
import type { ScoreDay, rankScoreChanges } from "./recommendations";
import { rankLeadingSectors, type SectorLeadership } from "./sector-leadership";

export function calculateSectorLeadership(
  publication: SectorPublication | null, current: ScoreDay, previous: ScoreDay,
  ranked: ReturnType<typeof rankScoreChanges>, now: Date,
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
  const trades = (day: ScoreDay) => new Map(closingActivity(day.date, day.previous ?? undefined, now)?.stocks.map(row => [row.code, row]));
  const result = rankLeadingSectors(members, current, previous, ranked, trades(current), trades(previous));
  return result && { ...result, date: current.date, previous: previous.date, classifications };
}
