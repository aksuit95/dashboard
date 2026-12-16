import { describe, expect, it } from "vitest";
import { mergeUsEarnings, parseNasdaqEarnings, rankedCompanies, retainReports } from "./us-earnings";

function nasdaqDay(rows: unknown) {
  return { data: { asOf: "Thu, Dec 17, 2026", rows }, status: { rCode: 200 } };
}

describe("US earnings schedule", () => {
  it("converts US sessions to KST dates without introducing a clock time", () => {
    const events = parseNasdaqEarnings(nasdaqDay([
      { symbol: "MU", time: "time-after-hours", epsForecast: "$37.95" },
      { symbol: "WMT", time: "time-pre-market", epsForecast: "N/A" },
      { symbol: "AAPL", time: "time-not-supplied" },
      { symbol: "GOOG", time: "time-after-hours" },
    ]), "2026-12-17");
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ date: "2026-12-18", time: null, tentative: true, forecast: "$37.95" });
    expect(events[1]).toMatchObject({ date: "2026-12-17", time: null, tentative: true });
    expect(events[1].forecast).toBeUndefined();
    expect(events[2]).toMatchObject({ date: "2026-12-17", dateThrough: "2026-12-18", time: null, tentative: true });
    expect(mergeUsEarnings(events, "2026-12-18")).toContainEqual(events[2]);
  });

  it("distinguishes a valid empty day from failing or mismatched data", () => {
    expect(parseNasdaqEarnings(nasdaqDay(null), "2026-12-17")).toEqual([]);
    expect(() => parseNasdaqEarnings(nasdaqDay([]), "2026-12-16")).toThrow();
    expect(() => parseNasdaqEarnings(nasdaqDay({}), "2026-12-17")).toThrow();
  });

  it("keeps the official Micron listing and its separate call time when estimates conflict", () => {
    const [estimate] = parseNasdaqEarnings(nasdaqDay([{ symbol: "MU", time: "time-after-hours", epsForecast: "$37.95" }]), "2026-12-17");
    const wrongDate = { ...estimate, id: "us-earnings-mu-2026-12-20", date: "2026-12-20" };
    const found = mergeUsEarnings([estimate, wrongDate], "2026-12-09").filter(event => event.title.includes("(MU)"));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ date: "2026-12-18", time: null, forecast: "$37.95", sourceName: "Micron IR" });
    expect(found[0].tentative).toBeUndefined();
    expect(found[0].detail).toContain("실적 설명회 06:30 KST");
    expect(mergeUsEarnings([wrongDate], "2026-12-19").some(event => event.title.includes("(MU)"))).toBe(false);
  });
});

it("ranks companies by capitalization and excludes preferred shares and duplicate classes", () => {
  const rows = Array.from({length: 101}, (_, i) => ({symbol: "X" + i, name: "Stock", marketCap: String(i + 1)}));
  rows.push({symbol: "GOOGM", name: "Alphabet Preferred Stock", marketCap: "3000"});
  const names = rankedCompanies(rows);
  expect(names.X100).toBe("Stock");
  expect(names.X0).toBeUndefined();
  expect(names.GOOGM).toBeUndefined();
  expect(names.ORCL).toBe("오라클");
});

it("retains the after-hours date when Nasdaq replaces the session with EPS", () => {
  const old = parseNasdaqEarnings(nasdaqDay([{symbol:"AAPL", time:"time-after-hours"}]), "2026-12-17");
  const next = parseNasdaqEarnings(nasdaqDay([{symbol:"AAPL", time:"time-not-supplied", eps:"$1.23"}]), "2026-12-17");
  const saved = retainReports(next, old, "2026-12-19");
  expect(saved[0]).toMatchObject({date:"2026-12-18", actual:"$1.23", tentative:false});
  expect(retainReports([], saved, "2026-12-25")).toEqual([]);
});

it("shows Oracle in recent results through the seventh KST day", () => {
  const oracle = (today: string) => mergeUsEarnings([], today).find(event => event.title.includes("(ORCL)"));
  expect(oracle("2026-12-21")).toMatchObject({date:"2026-12-15", forecast:"$1.89", actual:"$2.04"});
  expect(oracle("2026-12-22")).toBeUndefined();
});
