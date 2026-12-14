import { describe, expect, it } from "vitest";
import { parseTradeItems, tradeBalance, tradeGrowth, tradeMonths } from "./korea-trade-items";

describe("월별 품목 수출입", () => {
  const points = [
    { month: "2025-11", exports: 100, imports: 0 },
    { month: "2026-09", exports: 80, imports: 60 },
    { month: "2026-11", exports: 120, imports: null },
  ];

  it("비교 월이 결측일 때 이전 관측값으로 메우지 않는다", () => {
    const byMonth = new Map(points.map(point => [point.month, point]));
    expect(tradeMonths(points, 3)[1]).toEqual({ month: "2026-10", exports: null, imports: null });
    expect(tradeGrowth(byMonth, "2026-11", "exports")).toBeCloseTo(20);
    expect(tradeGrowth(byMonth, "2026-11", "imports")).toBeNull();
    expect(tradeGrowth(byMonth, "2026-09", "exports")).toBeNull();
    expect(tradeBalance(points[2])).toBeNull();
    expect(tradeBalance(points[1])).toBe(20);
  });

  it("출처와 단위가 일치하고 월 순서가 검증된 저장본만 표시한다", () => {
    const snapshot = {
      source: "관세청 품목별 수출입실적", fetchedAt: "2026-12-14T07:00:00Z", unit: "USD",
      items: [{ code: "854232", points }],
    };
    expect(parseTradeItems(snapshot)).toEqual(snapshot);
    expect(() => parseTradeItems({ ...snapshot, unit: "KRW" })).toThrow();
    expect(() => parseTradeItems({ ...snapshot, items: [{ code: "854232", points: [...points].reverse() }] })).toThrow();
  });
});
