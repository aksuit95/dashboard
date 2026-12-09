import { describe, expect, it } from "vitest";
import type { KofiaPublication } from "@/lib/sources/market-liquidity-publication";
import { summarizeBriefingFunding } from "./briefing-funding";

const now = new Date("2026-12-09T14:00:00+09:00");

function publication(collectedAt: string, balances: [string, number][], loans: [string, number][]) {
  return {
    balance: { collectedAt, value: balances.map(([date, deposits]) => ({ date, deposits })) },
    loans: { collectedAt, value: loans.map(([date, total]) => ({ date, total })) },
  } as KofiaPublication;
}

describe("briefing KOFIA balances", () => {
  it("preserves separate original dates and compares with the previous published observation", () => {
    const collectedAt = "2026-12-09T08:30:00+09:00";
    const saved = publication(collectedAt,
      [["2026-12-04", 91_395_700_000_000], ["2026-12-07", 92_242_000_000_000], ["2026-12-09", 95_000_000_000_000]],
      [["2026-12-04", 24_611_500_000_000]]);
    expect(summarizeBriefingFunding(saved, null, "2026-12-08", now)).toEqual([
      { label: "투자자예탁금", value: "92.24조 원", basis: "2026-12-07", comparison: "2026-12-04 대비 +8,463억 원", collectedAt },
      { label: "신용융자잔고", value: "24.61조 원", basis: "2026-12-04", comparison: null, collectedAt },
    ]);
  });

  it("uses a valid bundled publication when the dedicated data are too late or older", () => {
    const bundled = publication("2026-12-08T18:30:00+09:00", [["2026-12-07", 1e12]], [["2026-12-07", 2e12]]);
    const future = publication("2026-12-09T16:00:00+09:00", [["2026-12-08", 3e12]], [["2026-12-08", 4e12]]);
    const older = publication("2026-12-09T02:00:00+09:00", [["2026-12-04", 5e12]], []);
    for (const dedicated of [future, older]) {
      expect(summarizeBriefingFunding(dedicated, bundled, "2026-12-08", now).map(row => row.value)).toEqual(["1.00조 원", "2.00조 원"]);
    }
    expect(summarizeBriefingFunding(future, null, "2026-12-08", now).every(row => row.value === null && row.basis === null)).toBe(true);
  });
});
