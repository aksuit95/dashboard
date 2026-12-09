import type { krxCloseVerification } from "@/lib/market/market-live";
import { finite, positive, sign, type Group, type RankedStock, type ScoreSource, type Signal } from "./rank";
import { compareRadarTrends, confirmRadarTrend, type RadarTrend, type TrendConfirmation } from "./minervini";

export const recommendationLimit = 10;
export type RecommendationSide = "buy" | "sell";
export type RecommendationPeriod = "1" | "5";
export type Recommendation = {
  rank: number;
  side: RecommendationSide;
  score: number;
  previousScore: number;
  scoreChange: number;
  fiveSessionChange?: number;
  supportCount: number;
  stock: RankedStock;
  reasons: Signal[];
  opposing?: Signal;
  buyStretch?: { sectorExcess: number; penalty: number; rankingScore: number };
  trend?: TrendConfirmation;
  streak?: { days: number; since: string };
};

export type RecommendationView = Omit<Recommendation, "stock"> & {
  stock: Pick<RankedStock, "code" | "name" | "market" | "sector" | "close" | "change" | "minervini">;
};

export type ScoreDay = {
  date: string;
  previous: string | null;
  capturedAt: string;
  reconstructedAt?: string;
  rows: RankedStock[];
  prices: Record<string, [previous: number, close: number]>;
  coverage: { flow: string[]; short: string[]; lending?: string[]; activity?: string[] };
  activityVerification?: typeof krxCloseVerification;
  available: ScoreSource[];
  trends?: Record<string, RadarTrend>;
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

function scoreStock(stock: RankedStock | undefined, date: string, sources: ReadonlySet<ScoreSource>) {
  if (!stock || !positive(stock.close) || !finite(stock.change)) return null;
  const signalsForScore = stock.signals.filter(signal => signal.scoreSource && sources.has(signal.scoreSource));
  const grouped = new Map<Group, Record<RecommendationSide, Signal[]>>();
  for (const signal of signalsForScore) {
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
  const side: RecommendationSide = buyScore >= sellScore ? "buy" : "sell";
  const support = votes[side].sort((a, b) => b.score - a.score);
  const counter = votes[side === "buy" ? "sell" : "buy"].sort((a, b) => b.score - a.score);
  const stronger = Math.max(buyScore, sellScore), weaker = Math.min(buyScore, sellScore);
  const net = stronger - weaker;
  const eligible = support.length >= 2 && support.some(vote => coreGroups.has(vote.reason.group)) && net >= 12 && weaker <= stronger * 0.6;

  // Volume can strengthen a supported move, but cannot establish its direction.
  const activitySignal = ((side === "buy" && stock.change > 0) || (side === "sell" && stock.change < 0))
    ? signalsForScore.filter(signal => signal.group === "activity" && signal.date === date && positive(signal.points))
      .sort((a, b) => b.points - a.points)[0] : undefined;
  const activity = (activitySignal?.points ?? 0) * 0.35;
  // We retain weak scores to measure the move from a quiet day into a qualified signal.
  const magnitude = net > 0 ? Math.min(100, Math.round((net + activity + 3 * Math.max(0, support.length - 1)) * 10) / 10) : 0;
  const score = magnitude === 0 || side === "buy" ? magnitude : -magnitude;
  return {
    side, score, eligible, stock, supportCount: support.length,
    reasons: [...support.map(vote => vote.reason), ...(activitySignal ? [activitySignal] : [])],
    opposing: counter[0]?.reason,
  };
}

function sharedScoreSources(current: ScoreDay, previous: ScoreDay) {
  const dailySources = ["flow", "short", "lending", "activity"] as const;
  const common = current.available.filter(source => previous.available.includes(source) && !dailySources.some(daily => daily === source));
  const dailyCoverage = dailySources.map(source => {
    const prior = new Set(previous.coverage[source]);
    return { source, codes: new Set(current.coverage[source]?.filter(code => prior.has(code))) };
  });
  return (code: string) => {
    const sources = new Set(common);
    for (const entry of dailyCoverage) if (entry.codes.has(code)) sources.add(entry.source);
    return sources;
  };
}

export function rankScoreChanges(current: ScoreDay | null, previous: ScoreDay | null) {
  if (!current || !previous || current.previous !== previous.date || current.date <= previous.date) return { buy: [], sell: [] };
  return rankChanges(current, previous, code => current.prices[code] && current.prices[code][0] === previous.prices[code]?.[1]);
}

function rankChanges(current: ScoreDay, previous: ScoreDay, hasContinuousCloses: (code: string) => boolean) {
  const results: Record<RecommendationSide, Recommendation[]> = { buy: [], sell: [] };
  const previousRows = new Map(previous.rows.map(row => [row.code, row]));
  const sourcesFor = sharedScoreSources(current, previous);
  const trends = compareRadarTrends(current.trends ?? {}, previous.trends ?? {}, hasContinuousCloses);
  for (const stock of current.rows) {
    const prices = current.prices[stock.code];
    if (!hasContinuousCloses(stock.code) || prices[1] !== stock.close) continue;
    const sources = sourcesFor(stock.code);
    const score = scoreStock(stock, current.date, sources);
    if (!score?.eligible) continue;
    const previousScore = scoreStock(previousRows.get(stock.code), previous.date, sources)?.score ?? 0;
    const scoreChange = Math.round((score.score - previousScore) * 10) / 10;
    if ((score.side === "buy" && scoreChange <= 0) || (score.side === "sell" && scoreChange >= 0)) continue;
    const { side, supportCount, reasons, opposing } = score;
    results[side].push({ rank: 0, side, score: score.score, previousScore, scoreChange, stock, supportCount, reasons, opposing,
      trend: confirmRadarTrend(trends.get(stock.code), side, stock.change) });
  }
  for (const rows of Object.values(results)) {
    rows.sort((a, b) => Math.abs(b.scoreChange) - Math.abs(a.scoreChange) || Math.abs(b.score) - Math.abs(a.score) ||
      b.supportCount - a.supportCount || a.stock.code.localeCompare(b.stock.code));
    rows.forEach((row, i) => { row.rank = i + 1; });
  }
  return results;
}

function fiveSessionWindow(sessions: readonly ScoreDay[]) {
  const [current] = sessions;
  const older = sessions[5];
  const comparisons = sessions.slice(0, -1);
  if (sessions.length !== 6 || comparisons.some((day, i) =>
    day.previous !== sessions[i + 1].date || day.date <= sessions[i + 1].date)) return null;
  const hasContinuousCloses = (code: string) => Boolean(older.prices[code]) && comparisons.every((day, i) =>
    day.prices[code] && day.prices[code][0] === sessions[i + 1].prices[code]?.[1]);
  return { current, older, hasContinuousCloses };
}

export function rankFiveSessionChanges(sessions: readonly ScoreDay[]) {
  const window = fiveSessionWindow(sessions);
  if (!window) return null;
  const { current, older, hasContinuousCloses } = window;
  return { older, hasContinuousCloses, ranked: rankChanges(current, older, hasContinuousCloses),
    coverage: comparisonCoverage(current, older, hasContinuousCloses) };
}

export function withFiveSessionChanges(
  ranked: Record<RecommendationSide, Recommendation[]>, sessions: readonly ScoreDay[],
) {
  const window = fiveSessionWindow(sessions);
  if (!window) return ranked;
  const { current, older, hasContinuousCloses } = window;
  const earlierRows = new Map(older.rows.map(row => [row.code, row]));
  const sourcesFor = sharedScoreSources(current, older);
  const annotate = (row: Recommendation) => {
    const { code } = row.stock;
    if (!hasContinuousCloses(code)) return row;
    const sources = sourcesFor(code);
    if (!sources.size) return row;
    const currentScore = scoreStock(row.stock, current.date, sources)?.score;
    if (currentScore === undefined) return row;
    const earlierScore = scoreStock(earlierRows.get(code), older.date, sources)?.score ?? 0;
    return { ...row, fiveSessionChange: Math.round((currentScore - earlierScore) * 10) / 10 };
  };
  return { buy: ranked.buy.map(annotate), sell: ranked.sell.map(annotate) };
}

export function comparisonCoverage(current: ScoreDay, previous: ScoreDay,
  hasContinuousCloses = (code: string) => current.prices[code][0] === previous.prices[code]?.[1],
) {
  const comparable = Object.keys(current.prices).filter(hasContinuousCloses);
  const shared = (source: "activity" | "short" | "lending") => {
    const today = new Set(current.coverage[source]), prior = new Set(previous.coverage[source]);
    return comparable.filter(code => today.has(code) && prior.has(code)).length;
  };
  return { prices: comparable.length, activity: shared("activity"), short: shared("short"), lending: shared("lending") };
}

export function shortlistRecommendations(rows: Recommendation[], onlyConfirmed: boolean) {
  return (onlyConfirmed ? rows.filter(row => row.trend?.state === "confirmed") : rows).slice(0, recommendationLimit)
    .map((row, i) => ({ ...row, rank: i + 1 }));
}

export function withRecommendationStreaks(
  ranked: Record<RecommendationSide, Recommendation[]>, current: ScoreDay, history: ReadonlyMap<string, ScoreDay>,
  rankPast: (current: ScoreDay, previous: ScoreDay) => typeof ranked = rankScoreChanges,
) {
  const sides = ["buy", "sell"] as const;
  const active = {
    buy: new Set(ranked.buy.slice(0, recommendationLimit).map(row => row.stock.code)),
    sell: new Set(ranked.sell.slice(0, recommendationLimit).map(row => row.stock.code)),
  };
  const streaks = new Map<string, NonNullable<Recommendation["streak"]>>();
  let day = current;
  while (active.buy.size || active.sell.size) {
    const past = day.previous ? history.get(day.previous) : undefined;
    const before = past?.previous ? history.get(past.previous) : undefined;
    if (!past || !before || past.date >= day.date || before.date >= past.date) break;
    const previous = rankPast(past, before);
    for (const side of sides) {
      const codes = new Set(previous[side].slice(0, recommendationLimit).map(row => row.stock.code));
      for (const code of active[side]) {
        if (codes.has(code)) streaks.set(code, { days: (streaks.get(code)?.days ?? 1) + 1, since: past.date });
        else active[side].delete(code);
      }
    }
    day = past;
  }
  const annotate = (row: Recommendation) => {
    const streak = streaks.get(row.stock.code);
    return streak ? { ...row, streak } : row;
  };
  return { buy: ranked.buy.map(annotate), sell: ranked.sell.map(annotate) };
}
