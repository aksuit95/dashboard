import { expect, it } from "vitest";
import { indicatorChange, selectIndicatorRange } from "./indicator-chart";
import { tradeSeries } from "./korea-trade";

const sample = {
  source: "관세청 · 한국은행 ECOS 901Y118", unit: "USD", fetchedAt: "2024-04-10T00:00:00Z",
  points: [
    { month: "2024-02", exports: 100_000_000, imports: 210_000_000 },
    { month: "2024-03", exports: 300_000_000, imports: 210_000_000 },
  ],
};

it("keeps the statistical month separate from retrieval and places only month-end observations", () => {
  const data = tradeSeries(sample);
  expect(data.exports.meta).toMatchObject({ asOf: "2024-03", fetchedAt: sample.fetchedAt });
  expect(data.exports.points).toEqual([{ date: "2024-02-29", value: 1 }, { date: "2024-03-31", value: 3 }]);
  expect(data.imports.points[0].value).toBe(2.1);
  expect(selectIndicatorRange(data.exports.points, "1W", "2024-04-10")).toEqual([]);
  expect(selectIndicatorRange(data.exports.points, "1M", "2024-03-10")).toEqual([data.exports.points[0]]);
});

it("preserves deficits and measures balance changes in hundred million USD", () => {
  const [start, end] = tradeSeries(sample).balance.points;
  expect(start.value).toBe(-1.1);
  expect(indicatorChange(end.value, start.value, "absolute", "억 달러")).toBe("+2.00 억 달러");
  expect(() => tradeSeries({ ...sample, unit: "KRW" })).toThrow();
});

it("rejects missing, duplicated or malformed months and incomplete trade pairs", () => {
  for (const invalid of [{ month: "2024-04" }, { month: "2024-02" }, { month: "2024-13" }, { imports: NaN }]) {
    expect(() => tradeSeries({ ...sample, points: [sample.points[0], { ...sample.points[1], ...invalid }] })).toThrow();
  }
});
