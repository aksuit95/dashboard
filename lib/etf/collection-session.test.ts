import { describe, expect, it } from "vitest";
import { etfCollectionRound } from "./collection-session";

const round = (day: string, clock: string) => etfCollectionRound(new Date(`${day}T${clock}:00+09:00`));

describe("ETF morning collection", () => {
  it("switches at 10:05 KST and keeps the same reference session after the close", () => {
    expect(round("2026-12-08", "10:04")).toEqual({ expected: "2026-12-04", dueToday: false });
    expect(round("2026-12-08", "10:05")).toEqual({ expected: "2026-12-07", dueToday: true });
    expect(round("2026-12-08", "20:00")).toEqual({ expected: "2026-12-07", dueToday: true });
  });

  it("targets the preceding trading day after a weekend, holiday, or special session", () => {
    expect(round("2026-12-25", "10:05").dueToday).toBe(false);
    expect(round("2026-12-27", "10:05").dueToday).toBe(false);
    expect(round("2026-12-28", "10:05")).toEqual({ expected: "2026-12-24", dueToday: true });
    expect(round("2026-11-20", "10:05")).toEqual({ expected: "2026-11-19", dueToday: true });
  });
});
