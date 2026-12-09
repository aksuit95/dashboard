import { sectorNames } from "@/config/sectors";
import { shiftDate } from "@/lib/market/market-hours";
import type { SectorPublication } from "@/lib/sources/sector-publication";
import { codePattern, median, percent } from "./rank";
import { rankScoreChanges, type Recommendation, type RecommendationSide, type ScoreDay } from "./recommendations";

// Keep rankings before the first revised KRX session on their original rule.
export const buyStretchStartDate = "2026-12-08";

const classifiedSectors = new Set<string>(sectorNames.filter(sector => sector !== "기타/미분류"));

export function rankPublishedScoreChanges(
  current: ScoreDay, previous: ScoreDay, publication: SectorPublication | null,
) {
  const ranked = rankScoreChanges(current, previous);
  return current.date < buyStretchStartDate ? ranked : applyBuyStretch(ranked, current, publication);
}

export function applyBuyStretch(
  ranked: Record<RecommendationSide, Recommendation[]>, current: ScoreDay, publication: SectorPublication | null,
) {
  if (!publication || !ranked.buy.length) return ranked;

  const earliest = shiftDate(current.date, -30);
  const cutoff = Date.parse(current.capturedAt);
  const groups = new Map<string, Map<string, number>>();
  for (const [universe, snapshots] of Object.entries(publication.snapshots)) {
    const date = Object.keys(snapshots).sort().findLast(day => day >= earliest && day <= current.date &&
      Date.parse(snapshots[day].fetchedAt) <= cutoff);
    if (!date) continue;
    const market = universe === "kospi200" ? "KOSPI" : "KOSDAQ";
    for (const { code, sector, tradable } of snapshots[date].rows) {
      if (!codePattern.test(code) || tradable === false || !classifiedSectors.has(sector)) continue;
      const pair = current.prices[code];
      if (!pair) continue;
      const key = `${market}:${sector}`;
      const moves = groups.get(key) ?? new Map<string, number>();
      if (!groups.has(key)) groups.set(key, moves);
      moves.set(code, percent(pair[1], pair[0]));
    }
  }

  const buy = ranked.buy.map(row => {
    const { code, market, sector } = row.stock;
    const moves = groups.get(`${market}:${sector}`);
    const move = moves?.get(code);
    if (move === undefined || !moves || moves.size < 5) return row;
    const peers = [...moves].flatMap(([peer, change]) => peer === code ? [] : [change]);
    const sectorExcess = move - median(peers);
    if (sectorExcess <= 5) return row;
    const penalty = Math.min(12, 1.5 * (sectorExcess - 5));
    return { ...row, buyStretch: { sectorExcess, penalty, rankingScore: row.scoreChange - penalty } };
  });
  buy.sort((a, b) => (b.buyStretch?.rankingScore ?? b.scoreChange) - (a.buyStretch?.rankingScore ?? a.scoreChange) || a.rank - b.rank);
  return { ...ranked, buy: buy.map((row, i) => ({ ...row, rank: i + 1 })) };
}
