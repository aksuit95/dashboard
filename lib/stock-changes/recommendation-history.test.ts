import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { Group, RankedStock } from "./rank";
import { listRecommendationHistory, readRecommendationHistory, saveRecommendationHistory } from "./recommendation-history";
import type { ScoreDay } from "./recommendations";

const codes = Array.from({ length: 23 }, (_, i) => String(i + 1).padStart(6, "0"));

function session(date: string, previous: string, rows: RankedStock[]): ScoreDay {
  return { date, previous, rows, capturedAt: `${date}T20:00:00+09:00`,
    prices: Object.fromEntries(codes.map(code => [code, [100, 100]])), available: ["price"],
    coverage: { flow: codes, short: [] } };
}

function candidates(date: string, points: number): RankedStock[] {
  return codes.map((code, i) => {
    const direction = i < 12 ? "up" : "down";
    return { code, name: code, market: "KOSPI", close: 100, rank: i + 1, score: 30, groupCount: 2,
      change: direction === "up" ? 3 : -3, benchmark: null,
      signals: (["price", "flow"] as const satisfies Group[]).map(group =>
        ({ group, direction, points, date, label: group, detail: "", href: "/", scoreSource: group })),
    };
  });
}

it("stores at most ten per side, refreshes the latest date, and preserves earlier dates", async () => {
  const directory = await mkdtemp(join(tmpdir(), "stock-radar-history-"));
  try {
    const base = session("2026-12-02", "2026-12-01", []);
    const first = session("2026-12-03", base.date, candidates("2026-12-03", 10));
    const second = session("2026-12-04", first.date, candidates("2026-12-04", 18));
    const days = new Map([base, first, second].map(day => [day.date, day]));
    const now = new Date("2026-12-07T08:00:00+09:00");
    expect(await saveRecommendationHistory(days, now, directory)).toEqual([first.date, second.date]);
    expect(await listRecommendationHistory(directory)).toEqual([second.date, first.date]);
    const initial = await readRecommendationHistory(first.date, directory);
    expect(initial?.recommendations.buy).toHaveLength(10);
    expect(initial?.recommendations.sell).toHaveLength(10);
    expect(initial?.recommendations.buy[0].stock).not.toHaveProperty("signals");
    expect(await saveRecommendationHistory(days, new Date(now.getTime() + 1000), directory)).toEqual([]);
    days.set(first.date, { ...first, rows: candidates(first.date, 12) });
    expect(await saveRecommendationHistory(days, new Date(now.getTime() + 2000), directory)).toEqual([second.date]);
    expect(await readRecommendationHistory(first.date, directory)).toEqual(initial);
    expect((await readRecommendationHistory(second.date, directory))?.recommendations.buy[0].scoreChange).toBe(12);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
