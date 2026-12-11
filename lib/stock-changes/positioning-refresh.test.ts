import { describe, expect, it } from "vitest";
import { applyPositioningUpdates } from "./positioning-refresh";
import type { RankedStock, Signal } from "./rank";
import { rankScoreChanges, type ScoreDay } from "./recommendations";

const date = "2026-12-07";
const previousDate = "2026-12-04";
const code = "005930";
const now = new Date("2026-12-07T23:40:00+09:00");
const price: Signal = { group: "price", scoreSource: "price", date, label: "주가 상승",
  detail: "", direction: "up", points: 12, href: "/" };
const short: Signal = { group: "short", scoreSource: "short", date, label: "공매도 비중 축소",
  detail: "", direction: "down", points: 14, href: "/" };
const lending: Signal = { ...short, scoreSource: "lending", label: "대차잔고 증가", direction: "up", points: 5 };
const stock = (signals: Signal[]): RankedStock =>
  ({ code, name: "삼성전자", market: "KOSPI", close: 105, rank: 1, score: 0, groupCount: 1, change: 5, benchmark: 0, signals });
const day = (signals: Signal[], positioning = false): ScoreDay => ({
  date, previous: previousDate, capturedAt: "2026-12-07T17:00:00+09:00", prices: { [code]: [100, 105] },
  available: ["price"], rows: [stock(signals)], coverage: { flow: [], short: positioning ? [code] : [], lending: [code] },
});
const previous: ScoreDay = { ...day([], true), date: previousDate, previous: "2026-12-03", prices: { [code]: [99, 100] }, rows: [] };

describe("게시된 공매도·대차잔고의 재계산", () => {
  it("가격과 비교 종목 수가 같아도 수정된 공매도 신호를 순위에 반영한다", () => {
    const current = day([price, { ...short, direction: "up" }], true);
    expect(rankScoreChanges(current, previous).buy).toHaveLength(0);
    const update = { source: "short" as const, covered: new Set([code]), signals: new Map([[code, [short]]]) };
    const refreshed = applyPositioningUpdates(current, previous, [update], now);
    expect(refreshed.prices).toBe(current.prices);
    expect(refreshed.coverage.short).toEqual([code]);
    expect(rankScoreChanges(refreshed, previous).buy[0].reasons).toContainEqual(short);
    expect(applyPositioningUpdates(refreshed, previous, [update], new Date(now.getTime() + 1000))).toBe(refreshed);
  });

  it("확인된 중립 공매도 값은 기존 신호를 지우고 미수집 대차잔고는 보존한다", () => {
    const current = day([price, short, lending], true);
    const refreshed = applyPositioningUpdates(current, previous, [
      { source: "short", covered: new Set([code]), signals: new Map() },
      { source: "lending", covered: new Set(), signals: new Map() },
    ], now);
    expect(refreshed.rows[0].signals).toEqual([price, lending]);
    expect(refreshed.coverage).toEqual(current.coverage);
    expect(refreshed.capturedAt).toBe(now.toISOString());
  });

  it("회복된 투자자별 수급을 검증된 기존 종가에 결합한다", () => {
    const current = day([price, lending], true);
    const flow = { ...price, group: "flow", scoreSource: "flow", label: "외국인 순매수 확대" } satisfies Signal;
    const refreshed = applyPositioningUpdates(current, previous, [
      { source: "flow", covered: new Set([code]), signals: new Map([[code, [flow]]]) },
    ], now);
    expect(refreshed.prices).toBe(current.prices);
    expect(refreshed.coverage.flow).toEqual([code]);
    expect(refreshed.rows[0].signals).toEqual([price, lending, flow]);
  });
});
