import { describe, expect, it } from "vitest";
import { summarizeVerificationReport } from "./verification-report";
import { verificationSchedule, type VerifiedPerformance } from "./verified-performance";
import type { VerifiedPublication } from "./verified-publication";

const code = "005930";
const buy = { rank: 1, code, name: "삼성전자", market: "KOSPI" as const };
const sell = { rank: 1, code: "247540", name: "에코프로비엠", market: "KOSDAQ" as const };

function publication(date: string, commit: string): VerifiedPublication {
  return { version: 1, period: "1", date, publishedAt: `${date}T18:00:00+09:00`, commit, recommendations: { buy: [buy], sell: [sell] } };
}

function result(cohort: VerifiedPublication, rows: VerifiedPerformance["rows"]): VerifiedPerformance {
  const { entry, targets } = verificationSchedule(cohort.publishedAt);
  return { version: 1, period: cohort.period, date: cohort.date, commit: cohort.commit, entry, targets, rows };
}

describe("verified radar report", () => {
  it("pools valid events by side, counts repeated stocks across dates, and separates waiting from due", () => {
    const first = publication("2026-12-01", "a".repeat(40));
    const second = publication("2026-12-02", "b".repeat(40));
    const future = publication("2026-12-04", "c".repeat(40));
    const now = new Date("2026-12-04T17:00:00+09:00");
    const a = result(first, { [code]: { day1: { stock: 5, market: 2, excess: 3 } }, [sell.code]: { day1: { stock: -2, market: 1, excess: -3 } } });
    const b = result(second, { [code]: { day1: { stock: 2, market: 3, excess: -1 } } });
    const report = summarizeVerificationReport([first, second, future], [a, b, null], second.date, now);
    expect(report.periods.buy.day1).toEqual({ median: 1, paired: 2, due: 2, total: 3, unscheduled: 0 });
    expect(report.periods.sell.day1).toEqual({ median: -3, paired: 1, due: 2, total: 3, unscheduled: 0 });
    expect(report.periods.buy.day5).toEqual({ median: null, paired: 0, due: 0, total: 3, unscheduled: 0 });
    expect(report.selected?.bySide.buy[0].values.day1?.excess).toBe(-1);
  });

  it("counts a mature observation as missing if dates, publication identity, or paired returns cannot be verified", () => {
    const cohort = publication("2026-12-01", "a".repeat(40));
    const now = new Date("2026-12-04T17:00:00+09:00");
    const paired = result(cohort, { [code]: { day1: { stock: 5, market: 2, excess: 3 } } });
    const invalid = [
      { ...paired, commit: "b".repeat(40) },
      { ...paired, targets: { ...paired.targets, day1: "2026-12-01" } },
      { ...paired, rows: { [code]: { day1: { stock: 5, market: 2, excess: 8 } } } },
    ];
    for (const capture of invalid) {
      const report = summarizeVerificationReport([cohort], [capture], cohort.date, now);
      expect(report.periods.buy.day1).toEqual({ median: null, paired: 0, due: 1, total: 1, unscheduled: 0 });
      expect(report.selected?.bySide.buy[0].values).toEqual({});
    }
  });
});
