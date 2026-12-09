import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { atomicJson } from "@/lib/atomic-json";
import { readSectorPublication } from "@/lib/sources/sector-publication";
import { rankPublishedScoreChanges } from "./buy-stretch";
import { codePattern, finite, positive } from "./rank";
import {
  comparisonCoverage, recommendationLimit, shortlistRecommendations, withRecommendationStreaks,
  type RecommendationSide, type RecommendationView, type ScoreDay,
} from "./recommendations";
import { validatedSectorBasis, validSectorLeadership, type SectorLeadership } from "./sector-leadership";
import { calculateSectorLeadership } from "./sector-leadership-data";

export const recommendationHistoryDirectory = "data/stock-changes/history";
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const sides = ["buy", "sell"] as const;

export type RecommendationHistory = {
  version: 1; exchange: "KRX"; priceTime: "15:30 KST"; date: string; previous: string;
  capturedAt: string; savedAt: string; reconstructed: boolean; streakAvailable: boolean; compared: number;
  recommendations: Record<RecommendationSide, RecommendationView[]>;
  sectorLeadership?: SectorLeadership;
};

function validRows(rows: RecommendationView[], side: RecommendationSide) {
  return Array.isArray(rows) && rows.length <= recommendationLimit &&
    new Set(rows.map(row => row.stock?.code)).size === rows.length && rows.every((row, index) =>
      row.rank === index + 1 && row.side === side && codePattern.test(row.stock?.code) &&
      typeof row.stock.name === "string" && positive(row.stock.close) && finite(row.stock.change) &&
      finite(row.score) && finite(row.previousScore) && finite(row.scoreChange) && Array.isArray(row.reasons));
}

export async function readRecommendationHistory(date: string, directory = recommendationHistoryDirectory) {
  if (!datePattern.test(date)) return null;
  try {
    const data = JSON.parse(await readFile(join(directory, `${date}.json`), "utf8")) as RecommendationHistory;
    if (data.version !== 1 || data.exchange !== "KRX" || data.priceTime !== "15:30 KST" ||
        data.date !== date || !datePattern.test(data.previous) || data.date <= data.previous ||
        !Number.isFinite(Date.parse(data.capturedAt)) || Date.parse(data.capturedAt) < Date.parse(`${date}T15:30:00+09:00`) ||
        !Number.isFinite(Date.parse(data.savedAt)) || Date.parse(data.savedAt) < Date.parse(data.capturedAt) ||
        !Number.isSafeInteger(data.compared) || data.compared <= 0 ||
        !sides.every(side => validRows(data.recommendations[side], side))) throw new Error("저장된 순위의 형식이 올바르지 않습니다.");
    if (data.sectorLeadership && !validSectorLeadership(data.sectorLeadership, data.date, data.previous)) delete data.sectorLeadership;
    for (const row of data.sectorLeadership?.leaders ?? []) {
      if (!validatedSectorBasis(row)) delete row.basisStocks;
    }
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function listRecommendationHistory(directory = recommendationHistoryDirectory) {
  try {
    return (await readdir(directory, { withFileTypes: true })).flatMap(file => {
      const date = file.name.slice(0, -5);
      return file.isFile() && file.name.endsWith(".json") && datePattern.test(date) ? [date] : [];
    }).sort().reverse();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function restoreArchivedSectorBasis(saved: SectorLeadership, calculated: SectorLeadership) {
  if (saved.classifications.kospi200 !== calculated.classifications.kospi200 ||
      saved.classifications.kosdaq150 !== calculated.classifications.kosdaq150) return saved;
  const leaders = saved.leaders.map(row => {
    if (row.basisStocks) return row;
    const match = calculated.leaders.find(candidate => candidate.sector === row.sector &&
      candidate.compared === row.compared && candidate.members === row.members && candidate.rising === row.rising &&
      candidate.move === row.move && candidate.relativeMove === row.relativeMove);
    return match?.basisStocks ? { ...row, basisStocks: match.basisStocks } : row;
  });
  return leaders.every((row, index) => row === saved.leaders[index]) ? saved : { ...saved, leaders };
}

export async function saveRecommendationHistory(
  days: ReadonlyMap<string, ScoreDay>, now: Date, directory = recommendationHistoryDirectory,
) {
  const [archivedDates, sectors] = await Promise.all([
    listRecommendationHistory(directory), readSectorPublication().catch(() => null),
  ]);
  const archived = new Set(archivedDates);
  const rank = (day: ScoreDay, prior: ScoreDay) => rankPublishedScoreChanges(day, prior, sectors);
  const recent = [...days.keys()].sort().at(-1);
  const changed: string[] = [];
  for (const [date, current] of days) {
    const existing = archived.has(date) ? await readRecommendationHistory(date, directory) : null;
    const historical = existing && date !== recent;
    if (historical && existing.sectorLeadership?.leaders.every(row => row.basisStocks)) continue;
    const previous = current.previous ? days.get(current.previous) : undefined;
    if (!previous) continue;
    const compared = comparisonCoverage(current, previous).prices;
    if (!compared) continue;
    const ranked = rank(current, previous);
    const sectorLeadership = calculateSectorLeadership(sectors, current, previous, ranked, now);
    if (historical) {
      if (existing && sectorLeadership && existing.previous === sectorLeadership.previous) {
        const archivedLeadership = existing.sectorLeadership
          ? restoreArchivedSectorBasis(existing.sectorLeadership, sectorLeadership) : sectorLeadership;
        if (archivedLeadership === existing.sectorLeadership) continue;
        await atomicJson(join(directory, `${date}.json`), { ...existing, sectorLeadership: archivedLeadership });
        changed.push(date);
      }
      continue;
    }
    const withStreaks = withRecommendationStreaks(ranked, current, days, rank);
    const shortlist = (side: RecommendationSide): RecommendationView[] => shortlistRecommendations(withStreaks[side], false)
      .map(({ stock: { code, name, market, sector, close, change, minervini }, ...row }) =>
        ({ ...row, stock: { code, name, market, sector, close, change, minervini } }));
    const data: RecommendationHistory = {
      version: 1, exchange: "KRX", priceTime: "15:30 KST", date, previous: previous.date,
      capturedAt: current.capturedAt, savedAt: now.toISOString(), reconstructed: Boolean(current.reconstructedAt),
      streakAvailable: previous.previous !== null && days.has(previous.previous),
      compared, recommendations: { buy: shortlist("buy"), sell: shortlist("sell") },
    };
    const savedLeadership = sectorLeadership ?? existing?.sectorLeadership;
    if (savedLeadership && savedLeadership.previous === data.previous) data.sectorLeadership = savedLeadership;
    if (existing && JSON.stringify({ ...existing, savedAt: data.savedAt }) === JSON.stringify(data)) continue;
    await atomicJson(join(directory, `${date}.json`), data);
    changed.push(date);
  }
  return changed;
}
