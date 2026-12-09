import { describe, expect, it } from "vitest";
import { calendarCollectionRound, calendarCurrent } from "./calendar-collection";

const kst = (day: string, time: string) => Date.parse(day + "T" + time + ":00+09:00");
const day = "2026-12-03";
const round = kst(day, "02:30");
const now = kst(day, "02:50");
const saved = { updatedAt: new Date(kst(day, "02:31")).toISOString(), error: null };
const allFeeds = Object.fromEntries(["show", "ism", "dart", "krRate", "krCpi", "krJobs", "krIndustry", "krGdp", "krExports", "krConsensus", "usEarnings"]
  .map(key => [key, saved]));

describe("daily calendar publication", () => {
  it("uses the latest 02:30 KST round including a delay past midnight", () => {
    expect(calendarCollectionRound(kst(day, "02:29"))).toBe(kst("2026-12-02", "02:30"));
    expect(calendarCollectionRound(round)).toBe(round);
    expect(calendarCollectionRound(now)).toBe(round);
  });

  it("deduplicates only when all Korean and US feeds succeeded in the same round", () => {
    expect(calendarCurrent(allFeeds, round, now)).toBe(true);
    expect(calendarCurrent({ ...allFeeds, usEarnings: undefined }, round, now)).toBe(false);
    expect(calendarCurrent({ ...allFeeds, dart: { ...saved, error: "DART 수집 실패" } }, round, now)).toBe(false);
    expect(calendarCurrent({ ...allFeeds, ism: { ...saved, updatedAt: new Date(round - 1000).toISOString() } }, round, now)).toBe(false);
    expect(calendarCurrent({ ...allFeeds, krCpi: { ...saved, updatedAt: new Date(now + 1000).toISOString() } }, round, now)).toBe(false);
  });
});
