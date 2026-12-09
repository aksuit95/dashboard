import { describe, expect, it } from "vitest";
import { rankLeadingSectors } from "./sector-leadership";

const date = "2026-12-07";
const priorDate = "2026-12-04";
const baseMembers: Parameters<typeof rankLeadingSectors>[0] = [
  ...Array.from({ length: 20 }, (_, i) => ({ code: `k${i}`, universe: "kospi200" as const, sector: "기타/미분류" as const })),
  ...Array.from({ length: 20 }, (_, i) => ({ code: `q${i}`, universe: "kosdaq150" as const, sector: "기타/미분류" as const })),
];
const members = (prefix: string, sector: "반도체" | "2차전지" | "금융") =>
  Array.from({ length: 5 }, (_, i) => ({ code: `${prefix}${i}`, universe: "kospi200" as const, sector }));

function sample(groups: ReturnType<typeof members>, closes: number[]) {
  const universe = [...baseMembers, ...groups];
  const current = {
    date, previous: priorDate,
    prices: Object.fromEntries(universe.map(({ code }, i) => [code, [100, closes[i - baseMembers.length] ?? 100] as [number, number]])),
  };
  const previous = {
    date: priorDate, previous: "2026-12-03",
    prices: Object.fromEntries(universe.map(({ code }) => [code, [100, 100] as [number, number]])),
  };
  return { universe, current, previous };
}

describe("주도 섹터", () => {
  it("대장주 한 종목의 급등과 편입 종목이 적은 섹터를 걸러낸다", () => {
    const groups = [...members("s", "반도체"), ...members("b", "2차전지"), ...members("f", "금융").slice(0, 4)];
    const { universe, current, previous } = sample(groups, [130, 99, 100, 100, 101, 104, 104, 103, 102, 99, 120, 120, 120, 120]);
    const result = rankLeadingSectors(universe, current, previous, { buy: [], sell: [] }, new Map(), new Map());
    expect(result?.leaders.map(row => row.sector)).toEqual(["2차전지"]);
    expect(result?.leaders[0]).toMatchObject({ rising: 4, compared: 5, turnoverMultiple: null });
  });

  it("두 날의 종가와 일치하는 거래대금만 반영하고 매도 점수 변화는 상쇄한다", () => {
    const groups = [...members("s", "반도체"), ...members("b", "2차전지")];
    const { universe, current, previous } = sample(groups, groups.map(() => 103));
    const today = new Map(groups.map(({ code }) => [code, { price: code === "b0" || code === "b1" ? 105 : 103, turnover: 200 }]));
    const prior = new Map(groups.map(({ code }) => [code, { price: 100, turnover: 100 }]));
    const stock = { code: "s0", name: "테스트", market: "KOSPI" as const, rank: 1, score: 10, groupCount: 2, change: 3, benchmark: 0, signals: [] };
    const ranked = { buy: [{ stock, scoreChange: 30 }], sell: [{ stock: { ...stock, code: "s1" }, scoreChange: -20 }] };
    const result = rankLeadingSectors(universe, current, previous, ranked, today, prior);
    expect(result?.leaders).toMatchObject([
      { sector: "반도체", turnoverMultiple: 2, turnoverCompared: 5, radarChange: 2 },
      { sector: "2차전지", turnoverMultiple: null, turnoverCompared: 3 },
    ]);
  });

  it("기준가가 불연속인 종목을 제외하며 시장 데이터가 부족하면 섹터를 판정하지 않는다", () => {
    const { universe, current, previous } = sample(members("s", "반도체"), [103, 103, 103, 103, 103]);
    current.prices.s0 = [90, 103];
    expect(rankLeadingSectors(universe, current, previous, { buy: [], sell: [] }, new Map(), new Map())?.leaders).toEqual([]);
    for (let i = 0; i < 7; i++) delete current.prices[`q${i}`];
    expect(rankLeadingSectors(universe, current, previous, { buy: [], sell: [] }, new Map(), new Map())).toBeNull();
  });

  it("uses five-session endpoints for both returns and turnover when a close chain is supplied", () => {
    const groups = members("s", "반도체");
    const { universe, current, previous } = sample(groups, groups.map(() => 140));
    const older = { ...previous, date: "2026-11-30" };
    for (const { code } of groups) current.prices[code][0] = 130;
    const latestTrades = new Map(groups.map(({ code }) => [code, { price: 140, turnover: 180 }]));
    const olderTrades = new Map(groups.map(({ code }) => [code, { price: 100, turnover: 90 }]));
    const result = rankLeadingSectors(universe, current, older, { buy: [], sell: [] }, latestTrades, olderTrades, () => true);
    expect(result?.leaders[0].move).toBeCloseTo(40);
    expect(result?.leaders[0]).toMatchObject({ turnoverMultiple: 2, rising: 5, turnoverCompared: 5 });
    expect(rankLeadingSectors(universe, current, older, { buy: [], sell: [] }, latestTrades, olderTrades)).toBeNull();
  });
});
