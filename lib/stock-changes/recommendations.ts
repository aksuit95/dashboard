import { finite, positive, sign, type Group, type RankedStock, type Signal } from "./rank";

export const recommendationLimit = 10;
export type RecommendationSide = "buy" | "sell";
export type Recommendation = {
  rank: number;
  side: RecommendationSide;
  score: number;
  supportCount: number;
  stock: RankedStock;
  reasons: Signal[];
  opposing?: Signal;
  minerviniPoints?: number;
};

const weights: Record<Group, number> = { price: 1, flow: 1, company: 1, short: 0.6, overseas: 0.6, activity: 0, risk: 0 };
const coreGroups = new Set<Group>(["price", "flow", "company"]);
type Vote = { score: number; reason: Signal };

function signalSide(signal: Signal, change: number, date: string): RecommendationSide | null {
  if (!weights[signal.group] || signal.direction === "neutral" || !positive(signal.points)) return null;
  if (signal.group === "price" && signal.direction !== sign(change)) return null;
  if ((signal.group === "flow" || signal.group === "short") && signal.date !== date) return null;
  // Increases in short activity and borrowing support the sell side.
  if (signal.group === "short") return signal.direction === "up" ? "sell" : "buy";
  return signal.direction === "up" ? "buy" : "sell";
}

function groupScore(signals: Signal[]) {
  return (signals[0]?.points ?? 0) + (signals[1]?.points ?? 0) * 0.25;
}

function minerviniAdjustment(stock: RankedStock, side: RecommendationSide, date: string) {
  const evidence = stock.minervini;
  if (!evidence || evidence.date !== date) return undefined;
  // The composite score is the raw series used to derive the RS percentile.
  // Combine them into one momentum adjustment before adding the bullish VCP setup.
  const magnitude = Math.max(-1, Math.min(1, evidence.score / 50));
  const relativeRank = (evidence.rs - 50) / 50;
  const technical = 8 * (0.4 * magnitude + 0.6 * relativeRank) + (evidence.vcp ? 4 : 0);
  return Math.round((side === "buy" ? technical : -technical) * 10) / 10 || 0;
}

function scoreStock(stock: RankedStock, date: string): Recommendation | null {
  if (!positive(stock.close) || !finite(stock.change)) return null;
  const grouped = new Map<Group, Record<RecommendationSide, Signal[]>>();
  for (const signal of stock.signals) {
    const side = signalSide(signal, stock.change, date);
    if (!side) continue;
    const group = grouped.get(signal.group) ?? { buy: [], sell: [] };
    if (!grouped.has(signal.group)) grouped.set(signal.group, group);
    group[side].push(signal);
  }
  const votes: Record<RecommendationSide, Vote[]> = { buy: [], sell: [] };
  for (const [group, signals] of grouped) {
    const buy = signals.buy.sort((a, b) => b.points - a.points);
    const sell = signals.sell.sort((a, b) => b.points - a.points);
    const net = (groupScore(buy) - groupScore(sell)) * weights[group];
    if (Math.abs(net) < 3) continue;
    const side = net > 0 ? "buy" : "sell";
    votes[side].push({ score: Math.abs(net), reason: signals[side][0] });
  }
  const buyScore = votes.buy.reduce((sum, vote) => sum + vote.score, 0);
  const sellScore = votes.sell.reduce((sum, vote) => sum + vote.score, 0);
  const side = buyScore >= sellScore ? "buy" : "sell";
  const support = votes[side].sort((a, b) => b.score - a.score);
  const counter = votes[side === "buy" ? "sell" : "buy"].sort((a, b) => b.score - a.score);
  const stronger = Math.max(buyScore, sellScore), weaker = Math.min(buyScore, sellScore);
  const net = stronger - weaker;
  if (support.length < 2 || !support.some(vote => coreGroups.has(vote.reason.group)) || net < 12 || weaker > stronger * 0.6) return null;

  // Volume can strengthen a supported move, but cannot establish its direction.
  const activity = ((side === "buy" && stock.change > 0) || (side === "sell" && stock.change < 0))
    ? Math.max(0, ...stock.signals.filter(signal => signal.group === "activity" && signal.date === date).map(signal => signal.points)) * 0.35 : 0;
  const minerviniPoints = minerviniAdjustment(stock, side, date);
  const score = Math.min(100, Math.round((net + activity + 3 * (support.length - 1) + (minerviniPoints ?? 0)) * 10) / 10);
  return {
    rank: 0, side, score, stock, supportCount: support.length,
    reasons: support.map(vote => vote.reason),
    opposing: counter[0]?.reason, minerviniPoints,
  };
}

export function rankRecommendations(stocks: RankedStock[], date: string | null) {
  const results: Record<RecommendationSide, Recommendation[]> = { buy: [], sell: [] };
  if (!date) return results;
  for (const stock of stocks) {
    const recommendation = scoreStock(stock, date);
    if (recommendation) results[recommendation.side].push(recommendation);
  }
  for (const rows of Object.values(results)) {
    rows.sort((a, b) => b.score - a.score || b.supportCount - a.supportCount || a.stock.rank - b.stock.rank || a.stock.code.localeCompare(b.stock.code));
    rows.forEach((row, i) => { row.rank = i + 1; });
  }
  return results;
}
