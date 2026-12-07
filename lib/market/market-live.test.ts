import { describe, expect, it } from "vitest";
import { marketLiveIndexExtremes, summarizeMarketLiveStocks, type MarketLiveMember, type MarketLiveQuote } from "./market-live";

const asOf = "2026-11-20T10:00:00+09:00";
const cutoff = Date.parse(asOf) - 90_000;

it("compares both chart extremes with the same verified previous close", () => {
  const points = [99, 103, 96, 100].map(value => ({ time: asOf, value }));
  expect(marketLiveIndexExtremes(points, 100)).toEqual({
    high: { value: 103, changePct: 3 },
    low: { value: 96, changePct: -4 },
  });
  expect(marketLiveIndexExtremes(points, null)?.high).toEqual({ value: 103, changePct: null });
  expect(marketLiveIndexExtremes([], 100)).toBeUndefined();
});

describe("market live buy strength", () => {
  it("keeps twenty candidates per market for each regular-session closing ranking", () => {
    const closingTime = "2026-11-25T15:30:00+09:00";
    const markets = ["KOSPI", "KOSDAQ"] as const;
    const members: MarketLiveMember[] = markets.flatMap((market, index) =>
      Array.from({ length: 22 }, (_, rank) => ({
        code: String(index * 100 + rank + 1).padStart(6, "0"), name: String(rank), market, sector: "반도체",
      })));
    const quotes = members.map((member, rank) => ({ code: member.code, price: 101 + rank, turnover: 100 - rank, asOf: closingTime }));
    const closes = new Map(members.map(member => [member.code, 100]));
    const caps = new Map(members.map(member => [member.code, 1_000]));
    const summary = summarizeMarketLiveStocks(members, quotes, closes, Date.parse(closingTime), "change", caps);

    for (const market of markets) {
      expect(summary.leaders.filter(stock => stock.market === market)).toHaveLength(20);
      expect(summary.buyStrengthLeaders?.filter(stock => stock.market === market)).toHaveLength(20);
    }
    expect(summary.leaders.slice(0, 20).every(stock => stock.market === "KOSDAQ")).toBe(true);
    expect(summary.buyStrengthLeaders?.slice(0, 20).every(stock => stock.market === "KOSPI")).toBe(true);
    expect(summary.surgeLeaders).toEqual(summary.leaders);
  });

  it("ranks the full rising universe by turnover relative to market cap before applying per-market limits", () => {
    const largeCaps = Array.from({ length: 21 }, (_, i) => String(i + 1).padStart(6, "0"));
    const lowTurnover = "000100";
    const kosdaq = "000200";
    const codes = [...largeCaps, lowTurnover, kosdaq];
    const members: MarketLiveMember[] = codes.map(code => ({
      code, name: code, sector: "반도체", market: code === kosdaq ? "KOSDAQ" : "KOSPI",
    }));
    const quotes = codes.map(code => ({ code, price: 110, asOf, turnover: code === lowTurnover ? 50 : 100 }));
    const closes = new Map(codes.map(code => [code, 100]));
    const caps = new Map(codes.map(code => [code, code === lowTurnover ? 1_000 : 10_000]));

    const board = summarizeMarketLiveStocks(members, quotes, closes, cutoff, "turnover", caps);

    expect(board.leaders.some(stock => stock.code === lowTurnover)).toBe(false);
    expect(board.leaders.filter(stock => stock.market === "KOSPI")).toHaveLength(20);
    expect(board.buyStrengthLeaders?.[0]).toMatchObject({ code: lowTurnover, marketCap: 1_000, buyStrengthPct: 5 });
    expect(board.buyStrengthLeaders?.filter(stock => stock.market === "KOSPI")).toHaveLength(20);
    expect(board.buyStrengthLeaders?.filter(stock => stock.market === "KOSDAQ")).toHaveLength(1);
  });

  it("requires a fresh rising quote, positive turnover and a verified market cap", () => {
    const codes = ["000001", "000002", "000003", "000004", "000005", "000006"];
    const members: MarketLiveMember[] = codes.map(code => ({ code, name: code, market: "KOSPI", sector: "반도체" }));
    const quotes: MarketLiveQuote[] = [
      { code: codes[0], price: 110, turnover: 50, asOf },
      { code: codes[1], price: 99, turnover: 50, asOf },
      { code: codes[2], price: 110, turnover: 0, asOf },
      { code: codes[3], price: 110, turnover: 50, asOf: "2026-11-20T09:58:00+09:00" },
      { code: codes[4], price: 110, turnover: 50, asOf },
      { code: codes[5], price: 110, turnover: 50, asOf },
    ];
    const closes = new Map(codes.slice(0, -1).map(code => [code, 100]));
    const caps = new Map(codes.filter(code => code !== codes[4]).map(code => [code, 1_000]));

    expect(summarizeMarketLiveStocks(members, quotes, closes, cutoff, "turnover", caps).buyStrengthLeaders?.map(stock => stock.code))
      .toEqual([codes[0]]);
    expect(summarizeMarketLiveStocks(members, quotes, closes, cutoff, "change").buyStrengthLeaders).toBeUndefined();
  });
});

describe("market live surge ranking", () => {
  it("ranks by change across fresh KRX quotes with comparable closes, including rises with no turnover", () => {
    const members: MarketLiveMember[] = Array.from({ length: 7 }, (_, index) => ({
      code: String(index + 1).padStart(6, "0"),
      name: String(index + 1),
      market: index === 0 ? "KOSDAQ" : "KOSPI",
      sector: "반도체",
    }));
    const [top, boundary, highTurnover, loss, stale, unverified, fivePct] = members;
    const quotes: MarketLiveQuote[] = [
      { code: top.code, price: 120, turnover: null, asOf },
      { code: boundary.code, price: 115, turnover: 50, asOf },
      { code: highTurnover.code, price: 104, turnover: 10_000, asOf },
      { code: loss.code, price: 99, turnover: 40, asOf },
      { code: stale.code, price: 140, turnover: 40, asOf: "2026-11-20T09:58:00+09:00" },
      { code: unverified.code, price: 140, turnover: 40, asOf },
      { code: fivePct.code, price: 105, turnover: 40, asOf },
    ];
    const closes = new Map(members.filter(stock => stock !== unverified).map(stock => [stock.code, 100]));
    const { leaders, surgeLeaders } = summarizeMarketLiveStocks(members, quotes, closes, cutoff);

    expect(leaders[0].code).toBe(highTurnover.code);
    expect(surgeLeaders.map(({ code, changePct }) => [code, changePct])).toEqual([
      [top.code, 20], [boundary.code, 15], [fivePct.code, 5], [highTurnover.code, 4],
    ]);
  });
});
