import { describe, expect, it } from "vitest";
import { mergeUsEarnings, parseNasdaqEarnings } from "./us-earnings";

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
