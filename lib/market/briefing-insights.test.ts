import { describe, expect, it } from "vitest";
import { summarizeClosingBriefing } from "./briefing-insights";

type Report = Parameters<typeof summarizeClosingBriefing>[0];
const period = { base: "2026-12-07", end: "2026-12-08" };
const prices = [{ date: period.base, value: 100 }, { date: period.end, value: 102 }];
const report: Report = {
  type: "daily",
  period,
  indices: [{ id: "kospi", error: null, percent: 2, values: prices }],
  sectors: [{
    universe: "kospi200",
    error: null,
    rows: [
      { name: "단일종목", total: 1, valid: 1, value: 9 },
      { name: "운송", total: 4, valid: 4, value: -0.5 },
      { name: "반도체", total: 5, valid: 4, value: 2.5 },
    ],
    movers: { total: 200, up: 60, down: 125, flat: 5, missing: 10 },
  }],
  flows: [
    { universe: "kospi200", updatedAt: "2026-12-08T07:30:00Z", points: [{ date: period.end, foreign: -150_000_000, institution: 0 }] },
    { universe: "kosdaq150", updatedAt: null, points: [{ date: period.base, foreign: 900_000_000, institution: 300_000_000 }] },
  ],
  breadth: {
    version: 1,
    exchange: "KRX",
    priceBasis: "KRX_REGULAR_CLOSE_1530",
    source: "NAVER_KRX_CLOSE",
    asOf: period.end,
    fetchedAt: "2026-12-08T21:07:41.905Z",
    markets: {
      KOSPI: { above: 632, eligible: 774, high: 5, low: 0, eligible52w: 701 },
      KOSDAQ: { above: 0, eligible: 0, high: 0, low: 0, eligible52w: 0 },
    },
  },
};

describe("closing briefing insights", () => {
  it("relates index moves to verified participation and compares eligible sectors", () => {
    const insights = summarizeClosingBriefing(report);
    expect(insights[0].lines).toEqual([
      "코스피 +2.00% · 코스피200 상승 60·하락 125·보합 5 (190/200종목 확인). 지수 상승에도 확인한 구성종목은 하락이 더 많았습니다.",
    ]);
    expect(insights[1].lines).toEqual([
      "코스피 · 20일선 위 81.7% (632/774종목) · 52주 신고가 5·신저가 0 (701종목 비교)",
    ]);
    expect(insights[2].lines).toEqual([
      "코스피200 · 상위 반도체 +2.50% (4/5종목) · 하위 운송 -0.50% (4/4종목) · 격차 3.00%p",
    ]);
  });

  it("uses same-day KRX and NXT aggregate flow without replacing zero or mistaking an old point", () => {
    const insight = summarizeClosingBriefing(report).at(-1);
    expect(insight?.title).toContain("KRX·NXT 합산");
    expect(insight?.lines).toHaveLength(1);
    expect(insight?.lines[0]).toContain("코스피 시장 · 외국인 -1.5억 원 · 기관 0.0억 원");
    expect(insight?.lines[0]).toMatch(/원본 갱신 .* KST$/);
  });

  it.each([
    { base: "2026-11-18", end: "2026-11-19" },
    { base: "2026-11-19", end: "2026-11-20" },
  ])("omits price comparisons involving a special operating day (%j)", (special) => {
    const insights = summarizeClosingBriefing({
      ...report,
      period: special,
      flows: [{ universe: "kospi200", updatedAt: null, points: [{ date: special.end, foreign: null, institution: 100_000_000 }] }],
    });
    expect(insights).toEqual([{
      title: "투자자 순매수 · KRX·NXT 합산",
      lines: ["코스피 시장 · 기관 +1.0억 원"],
    }]);
  });

  it("omits stale breadth and stale or invalid index prices, while allowing old reports without movers", () => {
    const insights = summarizeClosingBriefing({
      ...report,
      indices: [{ id: "kospi", error: null, percent: 2, values: [{ date: period.base, value: 100 }, { date: period.end, value: null }] }],
      sectors: [{ universe: "kospi200", error: null, rows: [] }],
      breadth: { ...report.breadth!, asOf: period.base },
      flows: [],
    });
    expect(insights).toEqual([]);
  });

  it("leaves weekly reports without closing insights", () => {
    expect(summarizeClosingBriefing({ ...report, type: "weekly" })).toEqual([]);
  });
});
