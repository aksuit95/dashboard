import { minerviniUniverseIds, minerviniUniverses, type MinerviniUniverse } from "@/config/minervini";
import { sectorNames, type Sector } from "@/config/sectors";
import { codePattern, median, percent, positive } from "./rank";
import type { Recommendation, RecommendationSide, ScoreDay } from "./recommendations";

export const leadingSectorLimit = 5;
const coverageThreshold = 0.7;
const minimumMembers = 5;
const minimumRisingShare = 0.6;
const minimumRelativeMove = 0.25;

type Member = { code: string; universe: MinerviniUniverse; sector: Sector };
type Prices = Pick<ScoreDay, "date" | "previous" | "prices">;
type Trades = ReadonlyMap<string, { price: number; turnover: number }>;
type Ranked = Readonly<Record<RecommendationSide, readonly Pick<Recommendation, "stock" | "scoreChange">[]>>;
type MemberMove = SectorBasisStock & { universe: MinerviniUniverse; change: number; turnoverMultiple: number | null };

export type SectorBasisStock = { code: string; close: number };

export type LeadingSector = {
  sector: Sector; score: number; move: number; relativeMove: number; rising: number; compared: number; members: number;
  turnoverMultiple: number | null; turnoverCompared: number; radarChange: number;
  basisStocks?: SectorBasisStock[];
};
export type SectorLeadership = {
  date: string; previous: string; compared: number; members: number;
  classifications: Record<MinerviniUniverse, string>;
  leaders: LeadingSector[];
};

const points = (value: number) => Math.min(1, Math.max(0, value));
export const minimumSectorComparison = (members: number) => Math.max(minimumMembers, Math.ceil(members * coverageThreshold));

export function rankLeadingSectors(
  members: Member[], current: Prices, previous: Prices, ranked: Ranked, today: Trades, prior: Trades,
  spanCloses?: (code: string) => boolean,
) {
  if (current.date <= previous.date || (!spanCloses && current.previous !== previous.date)) return null;
  const marketMembers = { kospi200: 0, kosdaq150: 0 };
  const marketMoves: Record<MinerviniUniverse, number[]> = { kospi200: [], kosdaq150: [] };
  const sectorMembers = new Map<Sector, number>();
  const sectorMoves = new Map<Sector, MemberMove[]>();
  const scoreChanges = new Map([...ranked.buy, ...ranked.sell].map(row => [row.stock.code, row.scoreChange]));

  for (const { code, universe, sector } of members) {
    marketMembers[universe]++;
    sectorMembers.set(sector, (sectorMembers.get(sector) ?? 0) + 1);
    const pair = current.prices[code];
    const base = previous.prices[code]?.[1];
    const close = pair?.[1];
    if (!positive(base) || !positive(close) || !(spanCloses ? spanCloses(code) : pair[0] === base)) continue;
    const change = percent(close, base);
    if (!spanCloses && Math.abs(change) > 30.1) continue;
    const todayTrade = today.get(code), priorTrade = prior.get(code);
    const turnoverMultiple = todayTrade?.price === close && priorTrade?.price === base &&
      positive(todayTrade.turnover) && positive(priorTrade.turnover) ? todayTrade.turnover / priorTrade.turnover : null;
    marketMoves[universe].push(change);
    const moves = sectorMoves.get(sector) ?? [];
    if (!sectorMoves.has(sector)) sectorMoves.set(sector, moves);
    moves.push({ code, close, universe, change, turnoverMultiple });
  }

  if (minerviniUniverseIds.some(id => marketMoves[id].length < minimumSectorComparison(marketMembers[id]))) return null;

  const benchmark = { kospi200: median(marketMoves.kospi200), kosdaq150: median(marketMoves.kosdaq150) };
  const leaders = sectorNames.flatMap((sector): LeadingSector[] => {
    if (sector === "기타/미분류") return [];
    const moves = sectorMoves.get(sector) ?? [];
    const total = sectorMembers.get(sector) ?? 0;
    if (moves.length < minimumSectorComparison(total)) return [];
    const rising = moves.filter(row => row.change > 0).length;
    const risingShare = rising / moves.length;
    const move = median(moves.map(row => row.change));
    const relativeMove = median(moves.map(row => row.change - benchmark[row.universe]));
    if (move <= 0 || relativeMove < minimumRelativeMove || risingShare < minimumRisingShare) return [];
    const multiples = moves.flatMap(row => row.turnoverMultiple === null ? [] : [row.turnoverMultiple]);
    const turnoverMultiple = multiples.length >= Math.max(4, Math.ceil(moves.length * 0.6)) ? median(multiples) : null;
    const radarChange = moves.reduce((sum, row) => sum + (scoreChanges.get(row.code) ?? 0), 0) / moves.length;
    const score = 35 * points(relativeMove / 3) + 35 * points((risingShare - 0.5) / 0.4) +
      (turnoverMultiple === null ? 0 : 20 * points((turnoverMultiple - 1) / 0.75)) + 10 * points(radarChange / 15);
    return [{ sector, score, move, relativeMove, rising, compared: moves.length, members: total,
      turnoverMultiple, turnoverCompared: multiples.length, radarChange,
      basisStocks: moves.map(({ code, close }) => ({ code, close })).sort((a, b) => a.code.localeCompare(b.code)) }];
  }).sort((a, b) => b.score - a.score || b.relativeMove - a.relativeMove ||
    b.rising / b.compared - a.rising / a.compared || a.sector.localeCompare(b.sector, "ko"));
  return {
    leaders: leaders.slice(0, leadingSectorLimit),
    compared: marketMoves.kospi200.length + marketMoves.kosdaq150.length, members: members.length,
  };
}

export function validatedSectorBasis(row: LeadingSector): SectorBasisStock[] | undefined {
  const stocks = row.basisStocks;
  if (!Array.isArray(stocks) || stocks.length !== row.compared ||
      !stocks.every(stock => stock && codePattern.test(stock.code) && positive(stock.close)) ||
      new Set(stocks.map(stock => stock.code)).size !== stocks.length) return undefined;
  return stocks;
}

export function validSectorLeadership(value: SectorLeadership, date: string, previous: string) {
  return value?.date === date && value.previous === previous && Number.isSafeInteger(value.members) &&
    Number.isSafeInteger(value.compared) && value.compared > 0 && value.compared <= value.members &&
    minerviniUniverseIds.every(id => /^\d{4}-\d{2}-\d{2}$/.test(value.classifications?.[id]) && value.classifications[id] <= date) &&
    Array.isArray(value.leaders) && value.leaders.length <= leadingSectorLimit &&
    value.leaders.every(row => row && sectorNames.includes(row.sector) && row.sector !== "기타/미분류" &&
      Number.isFinite(row.score) && row.score >= 0 && row.score <= 100 &&
      Number.isFinite(row.move) && Number.isFinite(row.relativeMove) && Number.isFinite(row.radarChange) &&
      [row.rising, row.compared, row.members, row.turnoverCompared].every(Number.isSafeInteger) &&
      row.compared >= minimumMembers && row.compared <= row.members && row.rising >= 0 && row.rising <= row.compared &&
      row.turnoverCompared >= 0 && row.turnoverCompared <= row.compared &&
      (row.turnoverMultiple === null || positive(row.turnoverMultiple)));
}

export const sectorLeadershipUniverse = minerviniUniverseIds.map(id => minerviniUniverses[id].name).join("·");
