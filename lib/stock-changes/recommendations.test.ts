import { describe, expect, it } from "vitest";
import type { Direction, RankedStock, Signal } from "./rank";
import { rankFiveSessionChanges, rankScoreChanges, recommendationLimit, withFiveSessionChanges, withRecommendationStreaks, type ScoreDay } from "./recommendations";

const yesterday = "2026-12-03";
const today = "2026-12-04";
const signal = (group: "price" | "flow" | "short", direction: Direction, date: string, points = 12): Signal =>
  ({ group, direction, date, label: group, points, href: "/", detail: "", scoreSource: group });

function stock(code: string, date: string, side: "up" | "down", points = 12): RankedStock {
  return { code, name: code, market: "KOSPI", close: 100, rank: 1, score: 30, groupCount: 2,
    change: side === "up" ? 3 : -3, benchmark: null, signals: [signal("price", side, date, points), signal("flow", side, date, points)] };
}

function day(date: string, rows: RankedStock[], codes = rows.map(row => row.code)): ScoreDay {
  return { date, previous: date === today ? yesterday : "2026-12-02", capturedAt: `${date}T20:00:00+09:00`,
    rows, prices: Object.fromEntries(codes.map(code => [code, [100, 100]])), available: ["price"],
    coverage: { flow: codes, short: [] } };
}

describe("KRX recommendation score changes", () => {
  it("adds a five-session change with common inputs and leaves the daily order intact", () => {
    const code = "000001";
    const dates = [today, yesterday, "2026-12-02", "2026-12-01", "2026-11-30", "2026-11-27"];
    const sessions = dates.map((date, i) => ({
      ...day(date, [stock(code, date, i === 5 ? "down" : "up", i === 0 ? 18 : 12)]),
      previous: dates[i + 1] ?? "2026-11-26",
    }));
    const ranked = rankScoreChanges(sessions[0], sessions[1]);
    const result = withFiveSessionChanges(ranked, sessions);
    expect(result.buy).toEqual([{ ...ranked.buy[0], fiveSessionChange: 66 }]);
    expect(ranked.buy[0]).toMatchObject({ rank: 1, scoreChange: 12 });
    expect(withFiveSessionChanges(ranked, sessions.slice(0, 5))).toEqual(ranked);

    const partial = sessions.map((session, i) => i === 5 ? { ...session, coverage: { flow: [], short: [] } } : session);
    expect(withFiveSessionChanges(ranked, partial).buy[0].fiveSessionChange).toBe(30);
    const interrupted = sessions.map((session, i) => i === 2 ? { ...session, prices: {} } : session);
    expect(withFiveSessionChanges(ranked, interrupted)).toEqual(ranked);
  });

  it("ranks weekly candidates independently and skips symbols with a broken close series", () => {
    const codes = ["000001", "000002", "000003"];
    const dates = [today, yesterday, "2026-12-02", "2026-12-01", "2026-11-30", "2026-11-27"];
    const sessions = dates.map((date, i) => {
      const stocks = i === 5 ? [stock(codes[0], date, "down"), stock(codes[2], date, "up")] : [
        stock(codes[0], date, "up", i === 0 ? 18 : 12),
        stock(codes[1], date, "up", 18),
        stock(codes[2], date, "down", 18),
      ];
      return { ...day(date, stocks, codes), previous: dates[i + 1] ?? "2026-11-26" };
    });
    const daily = rankScoreChanges(sessions[0], sessions[1]);
    expect(daily.buy.map(row => row.stock.code)).toEqual([codes[0]]);
    expect(daily.sell).toEqual([]);
    const weekly = rankFiveSessionChanges(sessions);
    expect(weekly?.ranked.buy.map(row => [row.stock.code, row.scoreChange])).toEqual([[codes[0], 66], [codes[1], 39]]);
    expect(weekly?.ranked.sell.map(row => [row.stock.code, row.scoreChange])).toEqual([[codes[2], -66]]);
    expect(weekly?.coverage.prices).toBe(3);
    expect(rankFiveSessionChanges(sessions.slice(0, 5))).toBeNull();

    sessions[2].prices[codes[1]] = [100, 110];
    const interrupted = rankFiveSessionChanges(sessions);
    expect(interrupted?.coverage.prices).toBe(2);
    expect(interrupted?.ranked.buy.map(row => row.stock.code)).toEqual([codes[0]]);
    expect(rankScoreChanges(sessions[0], sessions[1])).toEqual(daily);
  });

  it("ranks each direction by the signed change before the current score", () => {
    const previous = day(yesterday, [
      stock("000001", yesterday, "up"), stock("000002", yesterday, "down"), stock("000004", yesterday, "up"),
    ], ["000001", "000002", "000003", "000004"]);
    const current = day(today, [
      stock("000001", today, "up", 18), stock("000002", today, "up"), stock("000003", today, "down", 18), stock("000004", today, "down"),
    ]);
    const result = rankScoreChanges(current, previous);
    expect(result.buy.map(row => [row.stock.code, row.previousScore, row.score, row.scoreChange]))
      .toEqual([["000002", -27, 27, 54], ["000001", 27, 39, 12]]);
    expect(result.sell.map(row => [row.stock.code, row.previousScore, row.score, row.scoreChange]))
      .toEqual([["000004", 27, -27, -54], ["000003", 0, -39, -39]]);
    expect(result.sell.map(row => row.rank)).toEqual([1, 2]);
    expect(recommendationLimit).toBe(10);
  });

  it("keeps only price-continuous pairs and treats verified quiet dates as zero", () => {
    const previous = day(yesterday, [], ["000001", "000002"]);
    const current = day(today, [stock("000001", today, "up"), stock("000002", today, "up"), stock("000003", today, "up")]);
    current.prices["000002"] = [50, 100];
    expect(rankScoreChanges(current, previous).buy.map(row => [row.stock.code, row.previousScore, row.scoreChange]))
      .toEqual([["000001", 0, 27]]);
    expect(rankScoreChanges(current, { ...previous, date: "2026-12-02" })).toEqual({ buy: [], sell: [] });
  });

  it("compares only shared sources and ignores stale directional signals", () => {
    const previous = day(yesterday, [], ["000001", "000002"]);
    previous.coverage.flow = ["000002"];
    const stale = stock("000002", today, "up");
    stale.signals[1].date = yesterday;
    expect(rankScoreChanges(day(today, [stock("000001", today, "up"), stale]), previous)).toEqual({ buy: [], sell: [] });
  });

  it("accepts verified lending independently and keeps both inputs in one group", () => {
    const code = "000001";
    const previous = day(yesterday, [], [code]);
    const candidate = stock(code, today, "down");
    const short = signal("short", "up", today, 12);
    candidate.signals = [candidate.signals[0], short, { ...short, scoreSource: "lending", points: 10 }];
    const current = day(today, [candidate]);
    previous.coverage.lending = current.coverage.lending = [code];
    current.coverage.short = [code];
    expect(rankScoreChanges(current, previous).sell[0]).toMatchObject({ score: -21, supportCount: 2 });
    previous.coverage.short = [code];
    expect(rankScoreChanges(current, previous).sell[0]).toMatchObject({ score: -23.7, supportCount: 2 });
    previous.coverage.lending = [];
    expect(rankScoreChanges(current, previous).sell[0]).toMatchObject({ score: -22.2, supportCount: 2 });
  });

  it("gives a turnover bonus only on a directionally supported and comparable move", () => {
    const code = "000001";
    const previous = day(yesterday, [], [code]);
    const candidate = stock(code, today, "up");
    candidate.signals.push({ ...signal("price", "up", today, 10), group: "activity", scoreSource: "activity" });
    const current = day(today, [candidate]);
    current.coverage.activity = [code];
    expect(rankScoreChanges(current, previous).buy[0].score).toBe(27);
    previous.coverage.activity = [code];
    const result = rankScoreChanges(current, previous).buy[0];
    expect(result.score).toBe(30.5);
    expect(result.reasons.map(reason => reason.group)).toEqual(["price", "flow", "activity"]);
    candidate.signals.splice(1, 1);
    expect(rankScoreChanges(current, previous).buy).toEqual([]);
  });

  it("requires the change to match today's qualified direction and keeps technical data as reference", () => {
    const previous = day(yesterday, [stock("000001", yesterday, "up", 18)], ["000001", "000002"]);
    const technical = stock("000002", today, "up");
    technical.minervini = { date: today, score: 100, rs: 100, vcp: true, observedAt: `${today}T17:00:00+09:00` };
    const result = rankScoreChanges(day(today, [stock("000001", today, "up"), technical]), previous);
    expect(result.sell).toEqual([]);
    expect(result.buy.map(row => [row.stock.code, row.score, row.scoreChange, row.stock.minervini?.vcp])).toEqual([["000002", 27, 27, true]]);
  });
});

describe("recommendation streaks", () => {
  it("counts KRX sessions across a weekend and restarts after an absent or opposite rank", () => {
    const codes = ["000001", "000002", "000003", "000004"];
    const base = day("2026-12-02", [], codes);
    const thu = day(yesterday, [
      stock("000001", yesterday, "up"), stock("000002", yesterday, "down"),
      stock("000003", yesterday, "down"), stock("000004", yesterday, "up"),
    ]);
    const fri = day(today, [
      stock("000001", today, "up", 14), stock("000002", today, "up", 14),
      stock("000003", today, "down", 14), stock("000004", today, "up"),
    ]);
    const monday = "2026-12-07";
    const mon = { ...day(monday, [
      stock("000001", monday, "up", 16), stock("000002", monday, "up", 16),
      stock("000003", monday, "down", 16), stock("000004", monday, "up", 16),
    ]), previous: today };
    const history = new Map([base, thu, fri].map(snapshot => [snapshot.date, snapshot]));
    const result = withRecommendationStreaks(rankScoreChanges(mon, fri), mon, history);
    expect(Object.fromEntries(result.buy.map(row => [row.stock.code, row.streak]))).toEqual({
      "000001": { days: 3, since: yesterday }, "000002": { days: 2, since: today }, "000004": undefined,
    });
    expect(result.sell[0].streak).toEqual({ days: 3, since: yesterday });
  });

  it("counts only the default top ten and stops at a missing archived session", () => {
    const codes = Array.from({ length: 11 }, (_, i) => String(i + 1).padStart(6, "0"));
    const candidate = codes.at(-1)!;
    const base = day("2026-12-02", [], codes);
    const previous = day(yesterday, codes.map(code => stock(code, yesterday, "up", code === candidate ? 12 : 18)));
    const current = day(today, [stock(candidate, today, "up", 18), stock(codes[0], today, "up", 20)]);
    const ranked = rankScoreChanges(current, previous);
    const result = withRecommendationStreaks(ranked, current, new Map([[base.date, base], [previous.date, previous]]));
    expect(result.buy.map(row => [row.stock.code, row.streak])).toEqual([
      [candidate, undefined], [codes[0], { days: 2, since: yesterday }],
    ]);
    const gap = withRecommendationStreaks(ranked, current, new Map([[previous.date, previous]]));
    expect(gap.buy.every(row => row.streak === undefined)).toBe(true);
  });
});
