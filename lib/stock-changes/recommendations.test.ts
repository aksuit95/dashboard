import { describe, expect, it } from "vitest";
import type { MinerviniEvidence, RankedStock, Signal } from "./rank";
import { holdingCodes, holdingsRisk, rankRecommendations, recommendationLimit } from "./recommendations";

const date = "2026-12-04";
const signal = (group: Signal["group"], direction: Signal["direction"], points = 12, asOf = date): Signal =>
  ({ group, direction, points, date: asOf, label: `${group} ${direction}`, detail: "", href: "/" });
const stock = (code: string, change: number | null, signals: Signal[], overrides: Partial<RankedStock> = {}): RankedStock =>
  ({ code, name: code, market: "KOSPI", close: 100, rank: 1, score: 30, groupCount: 2, change, benchmark: null, signals, ...overrides });
const minervini = (score: number, rs: number, vcp = false, asOf = date): MinerviniEvidence =>
  ({ score, rs, vcp, date: asOf, observedAt: `${asOf}T18:00:00+09:00` });

describe("directional recommendation ranking", () => {
  it("orders independently corroborated buy and sell candidates by directional score", () => {
    const rows = [
      stock("000001", 4, [signal("price", "up"), signal("flow", "up")], { score: 80 }),
      stock("000002", 7, [signal("price", "up", 18), signal("company", "up", 17), signal("activity", "neutral", 15)]),
      stock("000003", -6, [signal("price", "down", 16), signal("short", "up", 15)]),
      stock("000004", -3, [signal("price", "down"), signal("flow", "down")]),
    ];
    const result = rankRecommendations(rows, date);
    expect(result.buy.map(row => row.stock.code)).toEqual(["000002", "000001"]);
    expect(result.sell.map(row => row.stock.code)).toEqual(["000003", "000004"]);
    expect(result.sell[0].reasons.map(reason => reason.group)).toEqual(["price", "short"]);
    expect(result.buy.map(row => row.rank)).toEqual([1, 2]);
    expect(recommendationLimit).toBe(10);
  });

  it("does not assign a direction from neutral news, volume, or relative strength on a falling day", () => {
    const result = rankRecommendations([
      stock("000001", -2, [signal("price", "up", 18), signal("flow", "up"), signal("activity", "neutral", 15)]),
      stock("000002", 6, [signal("company", "neutral", 22), signal("activity", "up", 15), signal("flow", "up")]),
    ], date);
    expect(result).toEqual({ buy: [], sell: [] });
  });

  it("nets conflicts within a group and across groups", () => {
    const result = rankRecommendations([
      stock("000001", 5, [signal("price", "up"), signal("flow", "up"), signal("flow", "down")]),
      stock("000002", 5, [signal("price", "up", 16), signal("flow", "up", 12), signal("company", "down", 8)]),
    ], date);
    expect(result.buy.map(row => row.stock.code)).toEqual(["000002"]);
    expect(result.buy[0].score).toBe(23);
    expect(result.buy[0].opposing?.direction).toBe("down");
  });

  it("omits stale market signals and candidates with unverified close comparisons", () => {
    const result = rankRecommendations([
      stock("000001", 3, [signal("price", "up"), signal("flow", "up", 15, "2026-12-03")]),
      stock("000002", null, [signal("company", "up"), signal("flow", "up")]),
      stock("000003", 1, [signal("company", "up"), signal("flow", "up")], { close: undefined }),
    ], date);
    expect(result).toEqual({ buy: [], sell: [] });
  });

  it("keeps the same score and rank across Minervini inputs", () => {
    const positive = [signal("price", "up"), signal("flow", "up")];
    const result = rankRecommendations([
      stock("000003", 3, positive, { minervini: minervini(0, 50) }),
      stock("000002", 3, positive, { minervini: minervini(50, 50) }),
      stock("000001", 3, positive, { minervini: minervini(50, 100) }),
    ], date);
    expect(result.buy.map(row => [row.stock.code, row.score, row.stock.minervini?.rs])).toEqual([
      ["000001", 27, 100], ["000002", 27, 50], ["000003", 27, 50],
    ]);
  });

  it("lists sell-side risk only for explicitly held codes, with compact ranks", () => {
    const buy = [signal("price", "up"), signal("flow", "up")];
    const sell = [signal("price", "down"), signal("flow", "down")];
    const result = rankRecommendations([
      stock("000001", 3, buy, { minervini: minervini(50, 100) }),
      stock("000002", 3, buy, { minervini: minervini(50, 100, true) }),
      stock("000003", -3, sell, { minervini: minervini(50, 100, true) }),
      stock("000004", -3, sell, { minervini: minervini(-50, 0) }),
    ], date);
    expect(result.buy.map(row => [row.stock.code, row.score])).toEqual([["000001", 27], ["000002", 27]]);
    expect(holdingsRisk(result.sell, new Set(holdingCodes("000004, 000004, 000001"))).map(row => [row.stock.code, row.rank, row.score]))
      .toEqual([["000004", 1, 27]]);
    expect(holdingsRisk(result.sell, new Set())).toEqual([]);
  });

  it("ignores stale Minervini observations and does not turn them into a qualifying signal", () => {
    const result = rankRecommendations([
      stock("000001", 3, [signal("price", "up"), signal("flow", "up")], { minervini: minervini(50, 100, true, "2026-12-03") }),
      stock("000002", 3, [signal("price", "up")], { minervini: minervini(50, 100, true) }),
    ], date);
    expect(result.buy.map(row => [row.stock.code, row.score])).toEqual([["000001", 27]]);
  });
});
