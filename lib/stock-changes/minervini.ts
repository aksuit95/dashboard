import { MINERVINI, rsRanks, rsScore } from "@/lib/market/minervini";
import { positive, priceChange, type Stock } from "./rank";

export type RadarTrend = {
  market: Stock["market"];
  momentum: number;
  above50: boolean;
  below50: boolean;
  trendTemplate: boolean;
};

export type TrendConfirmation = {
  state: "confirmed" | "unconfirmed";
  previousRs: number;
  rs: number;
  above50: boolean;
  below50: boolean;
};

export function radarTrend(stock: Stock): RadarTrend | null {
  const history = stock.history;
  if (!history || history.length < 252 || !positive(stock.close) ||
      history.at(-1) !== stock.previous || priceChange(stock) == null) return null;
  const closes = [...history.slice(-252), stock.close];
  if (!closes.every(positive)) return null;
  const mean = (period: number) => closes.slice(-period).reduce((sum, close) => sum + close, 0) / period;
  const ma50 = mean(50), ma150 = mean(150), ma200 = mean(200);
  const above50 = stock.close > ma50, below50 = stock.close < ma50;
  // A rising 200-day mean requires each entering close to exceed the close leaving its window.
  const rising200 = closes.slice(-21).every((close, i) => close > closes[closes.length - 221 + i]);
  return {
    market: stock.market,
    momentum: rsScore(closes.map(close => ({ close })))!,
    above50,
    below50,
    trendTemplate: above50 && ma50 > ma150 && ma150 > ma200 && rising200,
  };
}

type TrendPair = { current: RadarTrend; previous: RadarTrend; rs: number; previousRs: number };

export function compareRadarTrends(current: Record<string, RadarTrend>, previous: Record<string, RadarTrend>, comparable: (code: string) => boolean) {
  const comparisons = new Map<string, TrendPair>();
  for (const market of ["KOSPI", "KOSDAQ"] as const) {
    const matched = Object.entries(current).flatMap(([code, trend]) =>
      trend.market === market && previous[code]?.market === market && comparable(code)
        ? [{ code, current: trend, previous: previous[code] }] : []);
    if (matched.length < 20) continue;
    const now = rsRanks(matched.map(row => ({ code: row.code, score: row.current.momentum })));
    const before = rsRanks(matched.map(row => ({ code: row.code, score: row.previous.momentum })));
    for (const row of matched) comparisons.set(row.code, { current: row.current, previous: row.previous, rs: now.get(row.code)!, previousRs: before.get(row.code)! });
  }
  return comparisons;
}

export function confirmRadarTrend(pair: TrendPair | undefined, side: "buy" | "sell", change: number | null): TrendConfirmation | undefined {
  if (!pair) return undefined;
  const { current, previous, rs, previousRs } = pair;
  const confirmed = change !== null && (side === "buy"
    ? change > 0 && current.trendTemplate && rs >= MINERVINI.rs && rs > previousRs && current.momentum > previous.momentum
    : change < 0 && current.below50 && rs < previousRs && current.momentum < previous.momentum);
  return { state: confirmed ? "confirmed" : "unconfirmed", rs, previousRs, above50: current.above50, below50: current.below50 };
}
