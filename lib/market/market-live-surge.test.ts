import { describe, expect, it, vi } from "vitest";
import type { MarketLiveResponse } from "./market-live";
import {
  readMarketLiveSurgeHistory, saveMarketLiveSurgeHistory, updateMarketLiveSurge, type MarketLiveSurgeHistory,
} from "./market-live-surge";

const date = "2026-12-01";
const at = (minutes: number, day = date) =>
  new Date(Date.parse(`${day}T10:00:00+09:00`) + minutes * 60_000).toISOString();
const stock = { code: "005930", name: "삼성전자", market: "KOSPI", sector: "반도체", changePct: -2, openPrice: 80 } as const;

function tracker(history: MarketLiveSurgeHistory = { date: null, collectedAt: 0, stocks: new Map() }) {
  function observe(
    minutes: number, price: number, turnover: number | null = null,
    { day = date, state = "open", quoteMinutes = minutes }: { day?: string; state?: MarketLiveResponse["state"]; quoteMinutes?: number } = {},
  ) {
    return updateMarketLiveSurge(history, {
      date: day, state, collectedAt: at(minutes, day),
      sectorStocks: [{ ...stock, price, turnover, asOf: at(quoteMinutes, day) }],
    });
  }
  return { observe, history };
}

describe("market live surge detection", () => {
  it("detects exactly +1% after five minutes regardless of the previous-close return", () => {
    const { observe } = tracker();
    expect(observe(0, 100, 100)?.compared.KOSPI).toBe(0);
    expect(observe(4, 100, 120)?.rows).toEqual([]);
    expect(observe(4.75, 101, 130)?.rows).toEqual([]);
    expect(observe(5, 101, 140)).toMatchObject({
      compared: { KOSPI: 1, KOSDAQ: 0 },
      rows: [{ changePct: -2, change5m: 1, change1m: 1, changeFromOpen: 26.25, turnover5m: 40, turnoverMultiple: null, detectedAt: at(5) }],
    });
  });

  it("compares the latest five-minute turnover with the preceding fifteen minutes independently of the one-minute move", () => {
    const { observe } = tracker();
    observe(0, 100, 100);
    observe(15, 100, 400);
    observe(19, 103, 550);
    const result = observe(20, 102, 660);
    expect(result?.rows[0]).toMatchObject({ change5m: 2, turnover5m: 260, turnoverMultiple: 2.6, detectedAt: at(20) });
    expect(result?.rows[0].change1m).toBeLessThan(0);

    observe(21, 100, 670);
    observe(25, 103, 680);
    expect(observe(26, 104, 700)?.rows[0]).toMatchObject({ detectedAt: at(26), change5m: 4, turnover5m: 30, turnoverMultiple: null });
  });

  it("keeps the price signal but drops turnover when cumulative values were reset during the window", () => {
    const { observe } = tracker();
    observe(0, 100, 100);
    observe(3, 100, 40);
    observe(4, 101, 105);
    expect(observe(5, 102, 130)?.rows[0]).toMatchObject({ change5m: 2, turnover5m: null, turnoverMultiple: null });
  });

  it("ignores stale, duplicate and out-of-order samples and never carries observations across sessions", () => {
    const { observe, history } = tracker();
    observe(0, 100);
    observe(0.25, 105, null, { quoteMinutes: 0 });
    expect(history.stocks.get(stock.code)?.points).toHaveLength(1);
    expect(observe(5, 101)?.rows[0]?.change5m).toBe(1);
    expect(observe(4.75, 110)).toBeNull();
    expect(observe(7, 105, null, { quoteMinutes: 5 })?.compared.KOSPI).toBe(0);
    expect(observe(8, 110)?.compared.KOSPI).toBe(0);
    expect(observe(9, 110, null, { state: "auction" })).toBeNull();
    expect(history.stocks.size).toBe(0);
    expect(observe(5, 120, null, { day: "2026-12-02" })?.compared.KOSPI).toBe(0);
  });
});

describe("market live surge session storage", () => {
  it("restores the same day's 20-minute comparison and detection time, and clears it at the end of continuous trading", () => {
    let saved: string | null = null;
    vi.stubGlobal("sessionStorage", {
      getItem: () => saved,
      setItem: (_key: string, value: string) => { saved = value; },
      removeItem: () => { saved = null; },
    });
    try {
      const page = tracker();
      page.observe(0, 100, 100);
      page.observe(15, 100, 400);
      page.observe(19, 101, 550);
      page.observe(20, 102, 660);
      saveMarketLiveSurgeHistory(page.history);

      const reopened = tracker(readMarketLiveSurgeHistory());
      expect(reopened.observe(20.25, 103, 690)?.rows[0]).toMatchObject({
        change5m: 3, turnover5m: 290, detectedAt: at(20),
      });
      expect(reopened.observe(20.25, 103, 690)?.rows[0].turnoverMultiple).toBeCloseTo(2.7619);
      expect(reopened.observe(21, 103, 690, { state: "auction" })).toBeNull();
      saveMarketLiveSurgeHistory(reopened.history);
      expect(readMarketLiveSurgeHistory().stocks.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses an empty history if the storage is unreadable or its format is invalid", () => {
    vi.stubGlobal("sessionStorage", { getItem: () => "invalid json" });
    try {
      expect(readMarketLiveSurgeHistory()).toEqual({ date: null, collectedAt: 0, stocks: new Map() });
      vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("blocked"); } });
      expect(readMarketLiveSurgeHistory().stocks.size).toBe(0);
      expect(() => saveMarketLiveSurgeHistory(tracker().history)).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
