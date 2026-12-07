import { describe, expect, it } from "vitest";
import { watchlistSession, captureWatchlist } from "./publication";
import { confirmWatch } from "./watchlist";
import type { ChangeBoard } from "./board";

const at = (date: string, hour: string) => new Date(`${date}T${hour}:00+09:00`);

describe("premarket watchlist", () => {
  it("keeps the prior completed close across the weekend and snapshots only before the open", () => {
    expect(watchlistSession(at("2026-12-07", "08:00"))).toEqual({ basis: "2026-12-04", session: "2026-12-07" });
    expect(watchlistSession(at("2026-12-07", "09:00"))).toBeNull();
    expect(watchlistSession(at("2026-12-06", "08:00"))).toBeNull();
  });

  it("skips the special session and a basis without a 15:30 close", () => {
    expect(watchlistSession(at("2026-11-19", "08:00"))).toBeNull();
    expect(watchlistSession(at("2026-11-20", "08:00"))).toBeNull();
    expect(captureWatchlist({ date: "2026-12-03", verified: 1, rows: [], error: null } as unknown as ChangeBoard, at("2026-12-07", "08:00"))).toBeNull();
  });

  it("requires a positive stock move above the index and continuity with the captured close", () => {
    expect(confirmWatch(100, { close: 103, previous: 100, change: 3 }, 1).state).toBe("confirmed");
    expect(confirmWatch(100, { close: 101, previous: 100, change: 1 }, 2).state).toBe("failed");
    expect(confirmWatch(100, { close: 99, previous: 100, change: -1 }, -3).state).toBe("failed");
    expect(confirmWatch(100, { close: 103, previous: 101, change: 2 }, 1).state).toBe("missing");
    expect(confirmWatch(100, { close: 103, previous: 100, change: 3 }, null).state).toBe("missing");
  });
});
