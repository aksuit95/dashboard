import { expect, it } from "vitest";
import { preliminaryView, type Preliminary } from "./trade-preliminary";

const snapshot: Preliminary = {
  unit: "USD",
  exports: { fetchedAt: "2026-12-11", rows: {
    "2026-11-10": { 반도체: 1e8, 선박: 0 }, "2026-11-20": { 반도체: 4e8 }, "2026-11-30": { 반도체: 5e8 },
    "2026-12-10": { 반도체: 3e8 },
  } },
  imports: { fetchedAt: "2026-12-11", rows: { "2026-11-10": { 반도체: 2e8 }, "2026-12-10": { 반도체: 1e8 } } },
};

it("compares identical cumulative periods and keeps actual closing dates", () => {
  const view = preliminaryView(snapshot, "반도체");
  expect(view.series.balance.points).toEqual([{ date: "2026-11-10", value: -1 }, { date: "2026-12-10", value: 2 }]);
  expect(preliminaryView(snapshot, "반도체", "end").latest).toBe("2026-11-30");
  expect(preliminaryView(snapshot, "반도체", "20").points).toHaveLength(1);
});

it("does not turn one-sided data into a balance", () => {
  const view = preliminaryView(snapshot, "선박");
  expect(view.points[0]).toMatchObject({ exports: 0, imports: null });
  expect(view.series.balance).toBeUndefined();
});
