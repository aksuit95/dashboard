import { afterEach, expect, it, vi } from "vitest";
import { loadChangeBoard } from "./board";
import { loadScoreChanges } from "./publication";
import { loadChangeView } from "./view";

vi.mock("./board", () => ({
  loadChangeBoard: vi.fn(async (now: Date) => ({ generatedAt: now.toISOString(), context: [], error: null })),
}));
vi.mock("./publication", () => ({ loadScoreChanges: vi.fn(async () => ({})) }));
vi.mock("./five-session-market-context", () => ({ loadFiveSessionMarketContext: async () => [] }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("shares the board across periods and concurrent requests without crossing the KRX close", async () => {
  vi.stubEnv("VERCEL", "1");
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-17T15:29:59+09:00"));
  const [first, again, weekly] = await Promise.all([loadChangeView("1"), loadChangeView("1"), loadChangeView("5")]);
  expect(first).toBe(again);
  expect(weekly.board).toBe(first.board);
  expect(loadChangeBoard).toHaveBeenCalledTimes(1);
  expect(loadScoreChanges).toHaveBeenCalledTimes(2);
  clock.mockReturnValue(Date.parse("2026-12-17T15:30:00+09:00"));
  expect((await loadChangeView("1")).board).not.toBe(first.board);
  expect(loadChangeBoard).toHaveBeenCalledTimes(2);
});
