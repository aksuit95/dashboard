import type { TradeMonth } from "./korea-trade";

export type TradeObservation = {
  month: string;
  exports: number | null;
  imports: number | null;
};

export type TradeTotalsSnapshot = {
  points: TradeMonth[];
  source: string;
  unit: string;
  fetchedAt: string;
};

export type TradeItemsSnapshot = {
  items: { code: string; points: TradeObservation[] }[];
  source: string;
  unit: string;
  fetchedAt: string;
};

export const tradeItemsPath = "/data/market-indicators-live/korea-trade-items.json";
export const customsTradeSource = "https://www.data.go.kr/data/15101609/openapi.do";

export function parseTradeItems(value: unknown): TradeItemsSnapshot {
  const snapshot = value as TradeItemsSnapshot;
  if (!snapshot || snapshot.source !== "관세청 품목별 수출입실적" || snapshot.unit !== "USD"
    || !Number.isFinite(Date.parse(snapshot.fetchedAt)) || !Array.isArray(snapshot.items) || !snapshot.items.length) {
    throw new Error("품목별 수출입 자료 형식 오류");
  }
  const knownCodes = new Set<string>();
  for (const item of snapshot.items) {
    if (!item || typeof item.code !== "string" || !/^(?:\d{2}|\d{4}|\d{6}|\d{10})$/.test(item.code)
      || knownCodes.has(item.code) || !Array.isArray(item.points) || !item.points.length) {
      throw new Error("품목별 HS 코드 형식 오류");
    }
    knownCodes.add(item.code);
    let previous = "";
    for (const point of item.points) {
      if (!point || typeof point.month !== "string" || !/^20\d{2}-(?:0[1-9]|1[0-2])$/.test(point.month)
        || point.month <= previous || !isTradeAmount(point.exports) || !isTradeAmount(point.imports)
        || (point.exports === null && point.imports === null)) {
        throw new Error("품목별 월간 거래액 형식 오류");
      }
      previous = point.month;
    }
  }
  return snapshot;
}

function isTradeAmount(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}

export function tradeBalance(point: TradeObservation | undefined): number | null {
  return point && point.exports !== null && point.imports !== null ? point.exports - point.imports : null;
}

export function tradeGrowth(points: Map<string, TradeObservation>, period: string, flow: "exports" | "imports"): number | null {
  const before = (Number(period.slice(0, 4)) - 1) + period.slice(4);
  const value = points.get(period)?.[flow];
  const baseline = points.get(before)?.[flow];
  return value == null || baseline == null || baseline === 0 ? null : (value / baseline - 1) * 100;
}

export function tradeMonths(points: TradeObservation[], count: number): TradeObservation[] {
  if (!points.length) return [];
  const ordinal = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
  const end = ordinal(points[points.length - 1].month);
  const from = Math.max(ordinal(points[0].month), end - count + 1);
  const byMonth = new Map(points.map(point => [point.month, point]));
  return Array.from({ length: end - from + 1 }, (_, index) => {
    const number = from + index;
    const month = `${Math.floor(number / 12)}-${String(number % 12 + 1).padStart(2, "0")}`;
    return byMonth.get(month) ?? { month, exports: null, imports: null };
  });
}
