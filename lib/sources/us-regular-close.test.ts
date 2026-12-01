import { describe, expect, it } from "vitest";
import { parseFxAtUsClose, parseUsRegularClose } from "./us-regular-close";
const meta = {
  symbol: "SKHY", currency: "USD", exchangeTimezoneName: "America/New_York",
  regularMarketPrice: 142.25, regularMarketTime: Date.parse("2026-11-11T21:00:00Z") / 1000,
  postMarketPrice: 999,
  currentTradingPeriod: { regular: { start: Date.parse("2026-11-11T14:30:00Z") / 1000, end: Date.parse("2026-11-11T21:00:00Z") / 1000 } },
};
const body = (value = meta) => ({ chart: { result: [{ meta: value }] } });
describe("completed US regular close metadata", () => {
  it("uses the verified completed regular close when the daily bar is missing", () => {
    expect(parseUsRegularClose(body(), "SKHY", "2026-11-11", new Date("2026-11-12T09:00:00+09:00"))).toEqual({ date: "2026-11-11", close: 142.25 });
  });
  it("rejects an open session, wrong date, symbol, or after-hours timestamp", () => {
    expect(parseUsRegularClose(body(), "SKHY", "2026-11-11", new Date("2026-11-11T20:59:59Z"))).toBeNull();
    expect(parseUsRegularClose(body(), "SKHY", "2026-11-10", new Date("2026-11-12T00:00:00Z"))).toBeNull();
    expect(parseUsRegularClose(body(), "OTHER", "2026-11-11", new Date("2026-11-12T00:00:00Z"))).toBeNull();
    expect(parseUsRegularClose(body({ ...meta, regularMarketTime: meta.regularMarketTime + 3600 }), "SKHY", "2026-11-11", new Date("2026-11-12T00:00:00Z"))).toBeNull();
    expect(parseUsRegularClose(body({ ...meta, regularMarketPrice: NaN }), "SKHY", "2026-11-11", new Date("2026-11-12T00:00:00Z"))).toBeNull();
  });
  it("reads the requested daily close even after the reference market period has moved to the next session", () => {
    const payload = { chart: { result: [{ meta: { ...meta, currentTradingPeriod: undefined },
      timestamp: [meta.currentTradingPeriod.regular.start], indicators: { quote: [{ close: [142.25] }] } }] } };
    expect(parseUsRegularClose(payload, "SKHY", "2026-11-11", new Date("2026-11-12T02:40:00Z"))).toEqual({ date: "2026-11-11", close: 142.25 });
  });
  it("rejects a same-day daily candle when Yahoo still reports an intraday snapshot", () => {
    const payload = { chart: { result: [{ meta: { ...meta, regularMarketTime: meta.regularMarketTime - 3600 },
      timestamp: [meta.currentTradingPeriod.regular.start], indicators: { quote: [{ close: [142.25] }] } }] } };
    expect(parseUsRegularClose(payload, "SKHY", "2026-11-11", new Date("2026-11-11T21:25:00Z"))).toBeNull();
  });
});

it("uses the five-minute USD/KRW bar ending at the early US close", () => {
  const end = Date.parse("2026-11-27T18:00:00Z");
  const payload = { chart: { result: [{ meta: { symbol: "KRW=X", currency: "KRW", instrumentType: "CURRENCY" },
    timestamp: [end / 1000 - 300, end / 1000], indicators: { quote: [{ close: [1343.53, 1350] }] } }] } };
  expect(parseFxAtUsClose(payload, "2026-11-27", new Date(end))).toEqual({ date: "2026-11-27", close: 1343.53 });
  expect(parseFxAtUsClose(payload, "2026-11-27", new Date(end - 1))).toBeNull();
  expect(parseFxAtUsClose(payload, "2026-11-30", new Date("2026-12-01T02:40:00Z"))).toBeNull();
});
