import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { Group, RankedStock } from "./rank";
import { listRecommendationHistory, readRecommendationHistory, saveFiveSessionRecommendationHistory, saveRecommendationHistory } from "./recommendation-history";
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
    expect(initial?.verificationVersion).toBeUndefined();
    expect((await readRecommendationHistory(second.date, directory))?.verificationVersion).toBe(1);
    expect(await saveRecommendationHistory(days, new Date(now.getTime() + 1000), directory)).toEqual([]);
    days.set(first.date, { ...first, rows: candidates(first.date, 12) });
    expect(await saveRecommendationHistory(days, new Date(now.getTime() + 2000), directory)).toEqual([second.date]);
    expect(await readRecommendationHistory(first.date, directory)).toEqual(initial);
    expect((await readRecommendationHistory(second.date, directory))?.recommendations.buy[0].scoreChange).toBe(12);
    expect((await readRecommendationHistory(second.date, directory))?.verificationVersion).toBe(1);

    const old = (await readRecommendationHistory(second.date, directory))!;
    const { verificationVersion: _version, ...legacy } = old;
    await writeFile(join(directory, `${second.date}.json`), JSON.stringify(legacy));
    days.set(second.date, { ...second, rows: candidates(second.date, 20) });
    expect(await saveRecommendationHistory(days, new Date(now.getTime() + 3000), directory)).toEqual([second.date]);
    expect((await readRecommendationHistory(second.date, directory))?.verificationVersion).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("stores a five-trading-session snapshot with market context and freezes it after the next session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "stock-radar-weekly-history-"));
  try {
    const dates = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09"];
    const [start,,,,, first, second] = dates;
    const sessions = dates.map((date, index) => session(date, dates[index - 1] ?? "2026-11-30", candidates(date, 9 + index)));
    const days = new Map(sessions.slice(0, 6).map(day => [day.date, day]));
    const fullContext = async () => [{ label: "KOSPI", value: "+2.00%", date: "2026-12-01 → 2026-12-08", basis: "KRX 15:30 KST", href: "/market-liquidity" }];
    const now = new Date("2026-12-08T21:00:00+09:00");
    expect(await saveFiveSessionRecommendationHistory(days, now, directory, fullContext)).toEqual([first]);
    const saved = await readRecommendationHistory(first, directory);
    expect(saved).toMatchObject({ period: "5", date: first, previous: start, context: await fullContext(), verificationVersion: 1 });
    expect(saved?.recommendations.buy).toHaveLength(10);
    expect(saved?.recommendations.sell).toHaveLength(10);
    const unavailable = async () => (await fullContext()).map(card => ({ ...card, value: "자료 없음" }));
    expect(await saveFiveSessionRecommendationHistory(days, now, directory, unavailable)).toEqual([]);
    days.set(second, sessions[6]);
    expect(await saveFiveSessionRecommendationHistory(days, new Date("2026-12-09T21:00:00+09:00"), directory, fullContext)).toEqual([second]);
    expect(await readRecommendationHistory(first, directory)).toEqual(saved);
    expect(await listRecommendationHistory(directory)).toEqual([second, first]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("does not enroll an old rank when it is the newest underlying data available", async () => {
  const directory = await mkdtemp(join(tmpdir(), "stock-radar-stale-history-"));
  try {
    const base = session("2026-12-03", "2026-12-02", candidates("2026-12-03", 10));
    const stale = session("2026-12-04", base.date, candidates("2026-12-04", 18));
    const now = new Date("2026-12-08T18:00:00+09:00");
    expect(await saveRecommendationHistory(new Map([[base.date, base], [stale.date, stale]]), now, directory)).toEqual([stale.date]);
    expect((await readRecommendationHistory(stale.date, directory))?.verificationVersion).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
