import { describe, expect, it } from "vitest";
import type { Stock } from "./rank";
import { compareRadarTrends, confirmRadarTrend, radarTrend, type RadarTrend } from "./minervini";
import { shortlistRecommendations, type Recommendation } from "./recommendations";

const rising: Stock = {
  code: "005930", market: "KOSPI", name: "삼성전자", history: Array.from({ length: 252 }, (_, i) => 100 + i),
  previous: 351, reference: 351, close: 352,
};
const basic = (momentum: number, overrides?: Partial<RadarTrend>): RadarTrend => ({
  market: "KOSPI", momentum, above50: true, below50: false, trendTemplate: true, ...overrides,
});

describe("radar Minervini confirmation", () => {
  it("requires a full price-continuous close history and checks the moving-average template", () => {
    expect(radarTrend(rising)).toMatchObject({ above50: true, below50: false, trendTemplate: true });
    const falling = Array.from({ length: 252 }, (_, i) => 400 - i);
    expect(radarTrend({ ...rising, history: falling, previous: 149, reference: 149, close: 148 }))
      .toMatchObject({ above50: false, below50: true, trendTemplate: false });
    expect(radarTrend({ ...rising, history: rising.history!.slice(1) })).toBeNull();
    expect(radarTrend({ ...rising, reference: 350 })).toBeNull();
  });

  it("compares RS across the same pool of verified stocks and a sufficient market sample", () => {
    const peers = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [String(i), basic(i)]));
    const current = { ...peers, "0": basic(40), missing: basic(100) };
    const results = compareRadarTrends(current, peers, code => code !== "20");
    expect(results.size).toBe(20);
    expect(results.has("missing")).toBe(false);
    expect(results.has("20")).toBe(false);
    expect(confirmRadarTrend(results.get("0"), "buy", 2)).toMatchObject({ state: "confirmed", previousRs: 0, rs: 100 });
    expect(confirmRadarTrend(results.get("0"), "buy", -2)?.state).toBe("unconfirmed");
    expect(compareRadarTrends(current, peers, code => !["19", "20"].includes(code)).size).toBe(0);
  });

  it("requires a daily decline, 50-day weakness, and lower RS and momentum for sell confirmation", () => {
    const weak = basic(5, { above50: false, below50: true, trendTemplate: false });
    const pair = { current: weak, previous: basic(12), rs: 65, previousRs: 75 };
    expect(confirmRadarTrend(pair, "sell", -2)?.state).toBe("confirmed");
    expect(confirmRadarTrend(pair, "sell", 2)?.state).toBe("unconfirmed");
    expect(confirmRadarTrend({ ...pair, rs: 75 }, "sell", -2)?.state).toBe("unconfirmed");
    expect(confirmRadarTrend(undefined, "sell", -2)).toBeUndefined();
  });

  it("applies confirmation before the shortlist cap without changing score order", () => {
    const trend = { state: "confirmed" as const, previousRs: 70, rs: 75, above50: true, below50: false };
    const rows = Array.from({ length: 12 }, (_, i) => ({
      rank: i + 1, scoreChange: 12 - i, trend: i >= 10 ? trend : undefined,
    })) as Recommendation[];
    expect(shortlistRecommendations(rows, false)).toHaveLength(10);
    expect(shortlistRecommendations(rows, true).map(row => [row.rank, row.scoreChange])).toEqual([[1, 2], [2, 1]]);
  });
});
