import { describe, expect, it } from "vitest";
import { summarizeBriefingDerivatives } from "./briefing-derivatives";

const collectedAt = "2026-12-09T18:51:00+09:00";
const now = new Date("2026-12-09T19:00:00+09:00");
const daily = { start: "2026-12-08", end: "2026-12-08", base: "2026-12-07", days: ["2026-12-08"] };
const series = (points: [date: string, value: number][], timestamp = collectedAt) => ({
  value: points.map(([date, value]) => ({ date, value })), collectedAt: timestamp,
});
const publication = {
  derivativeSession: "KRX_DAY" as const,
  volatility: series([["2026-12-07", 50.8], ["2026-12-08", 51.27], ["2026-12-09", 55]]),
  putCall: series([["2026-12-08", 0.8227898], ["2026-12-09", 1.4]]),
  foreign: series([["2026-12-07", 651], ["2026-12-08", -2715], ["2026-12-09", 3000]]),
};

describe("briefing derivatives", () => {
  it("shows exact closing-session observations and only exact-date comparisons", () => {
    const metrics = summarizeBriefingDerivatives(publication, daily, now);
    expect(metrics).toMatchObject([
      { value: "51.27p", basis: "2026-12-08 · KRX 15:45 KST", comparison: "2026-12-07 대비 +0.47p", collectedAt },
      { value: "0.82배", basis: "2026-12-08 · KRX 주간 정규장", comparison: null, collectedAt },
      { value: "-2,715계약", basis: "2026-12-08 · KRX 주간 정규장", comparison: null, collectedAt },
    ]);
  });

  it("leaves values missing when the target date or its valid collection is missing", () => {
    const incomplete = {
      ...publication,
      volatility: series([["2026-12-07", 50.8], ["2026-12-09", 55]]),
      putCall: series([["2026-12-08", 0.8]], "2026-12-08T15:44:59+09:00"),
      foreign: series([["2026-12-08", 100]], "2026-12-09T19:01:00+09:00"),
    };
    expect(summarizeBriefingDerivatives(incomplete, daily, now).map(row => row.value)).toEqual([null, null, null]);
    expect(summarizeBriefingDerivatives(null, daily, now).map(row => row.value)).toEqual([null, null, null]);
  });

  it("only publishes a complete weekly futures total and preserves zero observations", () => {
    const weekly = { ...daily, start: "2026-12-07", base: "2026-12-04", days: ["2026-12-07", "2026-12-08"] };
    const complete = { ...publication, putCall: series([["2026-12-08", 0]]), foreign: series([["2026-12-07", 100], ["2026-12-08", -100]]) };
    expect(summarizeBriefingDerivatives(complete, weekly, now)).toMatchObject([
      { value: "51.27p", comparison: null },
      { value: "0.00배" },
      { value: "0계약", basis: "2026-12-07 ~ 2026-12-08 · 2거래일 합계 · KRX 주간 정규장" },
    ]);
    const missing = { ...publication, foreign: series([["2026-12-08", -100]]) };
    expect(summarizeBriefingDerivatives(missing, weekly, now)[2].value).toBeNull();
  });

  it("omits derivatives when the regular closing hours of a special session are inapplicable", () => {
    const end = "2026-11-19";
    const point = series([[end, 10]]);
    const special = { ...daily, start: end, end, days: [end], base: "2026-11-18" };
    const withSpecial = { ...publication, volatility: point, putCall: point, foreign: point };
    expect(summarizeBriefingDerivatives(withSpecial, special, now).map(row => row.value)).toEqual([null, null, null]);
    expect(summarizeBriefingDerivatives(withSpecial, special, now)[0].basis).toBe("2026-11-19 · KRX 특별 운영일");
  });
});
