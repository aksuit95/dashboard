import { describe, expect, it } from "vitest";
import { asiaMarketSession, clockSession, loadMarketBoard, loadMarketLiveGlobalQuotes, parseNaverFuturesQuote, parseYahooChartQuote, usCashSession, vendorCashSession } from "@/lib/sources/futures-board";

describe("선물·매크로 시세", () => {
  it("26개 지표를 성격별로 묶고 개별 조회 실패가 다른 지표를 가리지 않는다", async () => {
    const requested: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("prekospi.com")) throw new Error("night feed unavailable");
      if (url.includes("naver.com")) {
        return Response.json({ closePrice: "900", marketStatus: "OPEN" });
      }
      const symbol = decodeURIComponent(new URL(url).pathname.split("/").at(-1)!);
      requested.push(symbol);
      if (symbol === "000688.SS") throw new Error("upstream unavailable");
      return Response.json({ chart: { result: [{ meta: {
        regularMarketPrice: 100,
        fulldayChange: 1,
        fulldayChangePercent: 1.01,
        regularMarketTime: 1_700_000_000,
      } }] } });
    };
    const board = await loadMarketBoard(fetchImpl, new Date("2026-11-02T01:00:00Z"));
    expect(board.futures.map((card) => card.id)).toEqual(["K200-NIGHT", "FUT", "NQ=F", "ES=F"]);
    expect(board.futures[0]).toMatchObject({ price: null, session: "missing" });
    expect(board.asia.map((card) => card.id)).toEqual(["^N225", "^TWII", "000688.SS", "^HSI", "HSTECH.HK", "000001.SS", "399106.SZ", "399006.SZ", "^NSEI"]);
    expect(board.usIndices.map((card) => card.id)).toEqual(["^IXIC", "^GSPC", "^DJI", "^RUT"]);
    expect(board.europe.map((card) => card.id)).toEqual(["^FTSE", "^GDAXI", "^FCHI"]);
    expect(board.usIndicators.map((card) => card.id)).toEqual(["^SOX", "^VIX"]);
    expect(board.currencies.map((card) => card.id)).toEqual(["KRW=X", "DX-Y.NYB"]);
    expect(board.macro.map((card) => card.id)).toEqual(["^TNX", "CL=F"]);
    expect(requested).toHaveLength(24);
    expect(new Set(requested).size).toBe(24);
    expect(board.asia[2]).toMatchObject({ price: null, session: "missing" });
    expect(board.asia[0].price).toBe(100);
    expect(board.usIndicators[1]).toMatchObject({ price: 100, unit: "points" });
  });

  it("장중 화면은 요청한 여섯 지수만 조회하고 시세 실패를 종목별로 처리한다", async () => {
    const requested: string[] = [];
    const fetchImpl: typeof fetch = async input => {
      const url = new URL(String(input));
      const id = decodeURIComponent(url.pathname.split("/").at(-1)!);
      requested.push(id);
      expect(url.searchParams.get("range")).toBe("1d");
      if (id === "HSTECH.HK") return new Response(null, { status: 503 });
      return Response.json({ chart: { result: [{ meta: {
        regularMarketPrice: 101.5, chartPreviousClose: 100, fulldayChangePercent: 1.5,
        regularMarketTime: Date.parse("2026-11-20T01:35:00Z") / 1000,
      } }] } });
    };

    const quotes = await loadMarketLiveGlobalQuotes(fetchImpl, new Date("2026-11-20T01:36:00Z"));
    expect(requested).toEqual(["NQ=F", "ES=F", "^N225", "^TWII", "000688.SS", "HSTECH.HK"]);
    expect(quotes.slice(0, 5).every(quote => quote.changePct === 1.5)).toBe(true);
    expect(quotes.at(-1)).toMatchObject({ id: "HSTECH.HK", changePct: null, session: "missing" });
  });

  it("야후 전일 대비는 fulldayChange 를 쓴다", () => {
    const quote = parseYahooChartQuote({
      chart: {
        result: [{
          meta: {
            fulldayPrice: 28971,
            fulldayChange: -591,
            fulldayChangePercent: -2,
            chartPreviousClose: 29437.25,
            regularMarketTime: 1_700_000_000,
          },
        }],
      },
    });
    expect(quote).toEqual({
      price: 28971,
      change: -591,
      changePct: -2,
      tradedAtMs: 1_700_000_000_000,
      regularSession: null,
    });
  });

  it("expires the compact market lights at the exchange break, and keeps them off during the break", async () => {
    const quotesAt = (now: string) => loadMarketLiveGlobalQuotes(async input => {
      const id = decodeURIComponent(new URL(String(input)).pathname.split("/").at(-1)!);
      const day = "2026-11-02";
      const start = Date.parse(day + (id === "^N225" ? "T00:00:00Z" : "T01:30:00Z")) / 1000;
      return Response.json({ chart: { result: [{ meta: {
        regularMarketPrice: 100, regularMarketTime: Date.parse(now) / 1000 - 60,
        currentTradingPeriod: { regular: { start, end: Date.parse(day + "T07:00:00Z") / 1000 } },
      } }] } });
    }, new Date(now));
    const beforeLunch = await quotesAt("2026-11-02T02:29:00Z");
    expect(beforeLunch.find(quote => quote.id === "^N225")).toMatchObject({
      session: "open", openUntil: Date.parse("2026-11-02T02:30:00Z"),
    });
    expect((await quotesAt("2026-11-02T02:30:00Z")).find(quote => quote.id === "^N225")).toMatchObject({ session: "break" });

    const beforeCmePause = await quotesAt("2026-11-02T21:14:00Z");
    expect(beforeCmePause[0]).toMatchObject({ session: "open", openUntil: Date.parse("2026-11-02T21:15:00Z") });
    expect((await quotesAt("2026-11-02T21:20:00Z"))[0]).toMatchObject({ session: "break" });
    expect((await quotesAt("2026-11-02T22:20:00Z"))[1]).toMatchObject({ session: "break" });
    expect((await quotesAt("2026-11-07T10:00:00Z"))[1]).toMatchObject({ session: "closed" });
  });

  it("네이버 선물 장마감과 등락을 읽는다", () => {
    expect(parseNaverFuturesQuote({
      closePrice: "915.10",
      compareToPreviousClosePrice: "-19.90",
      fluctuationsRatio: "-2.13",
      marketStatus: "CLOSE",
    })).toEqual({ price: 915.1, change: -19.9, changePct: -2.13, session: "closed", delayed: false });
    expect(parseNaverFuturesQuote({ closePrice: "900", marketStatus: "OPEN" })?.session).toBe("open");
  });

  it("주간선물 종가를 야간 시세로 표시하지 않고 원본 시각과 지연을 전달한다", async () => {
    const fetchImpl: typeof fetch = async (_input, init) => {
      expect(init?.cache).toBe("no-store");
      return Response.json({ closePrice: "918.65", marketStatus: "CLOSE", localTradedAt: "2026-11-02T15:34:59+09:00", delayTime: 20 });
    };
    const board = await loadMarketBoard(fetchImpl, new Date("2026-11-02T23:00:00+09:00"));
    expect(board.futures[1]).toMatchObject({
      name: "코스피200 주간선물", session: "closed", price: 918.65,
      tradedAt: "2026-11-02T06:34:59.000Z", delayed: true,
    });
    expect(parseNaverFuturesQuote({ closePrice: "900", localTradedAt: "invalid" })?.tradedAt).toBeUndefined();
  });

  it("시세 시각이 20분을 넘으면 장마감이다", () => {
    const now = Date.parse("2026-10-30T07:00:00Z");
    expect(clockSession(now - 5 * 60 * 1000, now)).toBe("live");
    expect(clockSession(now - 21 * 60 * 1000, now)).toBe("closed");
    expect(clockSession(null, now)).toBe("closed");
  });

  it("아시아 거래 상태는 시세 지연과 별도로 세션·점심휴장을 반영한다", () => {
    const period = { startMs: Date.parse("2026-11-02T01:30:00Z"), endMs: Date.parse("2026-11-02T07:00:00Z") };
    expect(asiaMarketSession("000688.SS", period, new Date("2026-11-02T02:30:00Z"))).toBe("open");
    expect(asiaMarketSession("000688.SS", period, new Date("2026-11-02T03:30:00Z"))).toBe("break");
    expect(asiaMarketSession("000688.SS", period, new Date("2026-11-02T04:59:00Z"))).toBe("break");
    expect(asiaMarketSession("000688.SS", period, new Date("2026-11-02T05:00:00Z"))).toBe("open");
    expect(asiaMarketSession("000688.SS", period, new Date("2026-11-02T07:00:00Z"))).toBe("closed");
    expect(asiaMarketSession("000688.SS", period, new Date("2026-11-02T01:00:00Z"))).toBe("pre");
    const taiwan = { startMs: Date.parse("2026-11-02T01:00:00Z"), endMs: Date.parse("2026-11-02T05:30:00Z") };
    expect(asiaMarketSession("^TWII", taiwan, new Date("2026-11-02T04:23:00Z"))).toBe("open");
    expect(asiaMarketSession("^TWII", taiwan, new Date("2026-11-02T05:30:00Z"))).toBe("closed");
    expect(asiaMarketSession("^TWII", taiwan, new Date("2026-11-03T02:00:00Z"))).toBe("unknown");
    expect(asiaMarketSession("^TWII", null, new Date("2026-11-02T02:00:00Z"))).toBe("unknown");
    expect(asiaMarketSession("^TWII", taiwan, new Date("2026-11-07T02:00:00Z"))).toBe("closed");
    const japan = { startMs: Date.parse("2026-11-02T00:00:00Z"), endMs: Date.parse("2026-11-02T06:30:00Z") };
    expect(asiaMarketSession("^N225", japan, new Date("2026-11-02T02:30:00Z"))).toBe("break");
    expect(asiaMarketSession("^N225", japan, new Date("2026-11-02T03:30:00Z"))).toBe("open");
  });

  it("40분 지연된 대만 시세도 장중 상태를 유지하고 지연을 따로 표시한다", async () => {
    const now = new Date("2026-11-02T02:00:00Z");
    const fetchImpl: typeof fetch = async () => Response.json({ chart: { result: [{ meta: {
      regularMarketPrice: 100,
      regularMarketTime: now.getTime() / 1000 - 40 * 60,
      currentTradingPeriod: { regular: { start: Date.parse("2026-11-02T01:00:00Z") / 1000, end: Date.parse("2026-11-02T05:30:00Z") / 1000 } },
    } }] } });
    const board = await loadMarketBoard(fetchImpl, now);
    expect(board.asia[1]).toMatchObject({ session: "open", delayed: true, tradedAt: "2026-11-02T01:20:00.000Z" });
  });

  it("미국 정규장 밖이면 금리는 장마감이다", () => {
    expect(usCashSession(new Date("2026-10-30T14:00:00Z"))).toBe("live");
    expect(usCashSession(new Date("2026-10-30T21:00:00Z"))).toBe("closed");
    expect(usCashSession(new Date("2026-10-31T15:00:00Z"))).toBe("closed");
  });

  it("미국 현물 지수는 제공처 구간과 공통 캘린더가 겹칠 때만 거래 중으로 표시한다", () => {
    const period = (date: string) => ({
      startMs: Date.parse(date + "T09:30:00-05:00"),
      endMs: Date.parse(date + "T16:00:00-05:00"),
    });
    const us = "America/New_York";
    expect(vendorCashSession(period("2026-11-26"), new Date("2026-11-26T10:00:00-05:00"), us)).toBe("closed");
    expect(vendorCashSession(period("2026-11-27"), new Date("2026-11-27T12:59:59-05:00"), us)).toBe("open");
    expect(vendorCashSession(period("2026-11-27"), new Date("2026-11-27T13:00:00-05:00"), us)).toBe("closed");
    expect(vendorCashSession(period("2026-11-26"), new Date("2026-11-27T12:59:59-05:00"), us)).toBe("unknown");
  });

  it("홍콩은 12~13시 점심휴장·16시 마감이고 인도는 점심휴장이 없다", () => {
    const hongKong = { startMs: Date.parse("2026-11-12T09:30:00+08:00"), endMs: Date.parse("2026-11-12T16:00:00+08:00") };
    for (const symbol of ["^HSI", "HSTECH.HK"]) {
      expect(asiaMarketSession(symbol, hongKong, new Date("2026-11-12T11:45:00+08:00"))).toBe("open");
      expect(asiaMarketSession(symbol, hongKong, new Date("2026-11-12T12:00:00+08:00"))).toBe("break");
      expect(asiaMarketSession(symbol, hongKong, new Date("2026-11-12T13:00:00+08:00"))).toBe("open");
      expect(asiaMarketSession(symbol, hongKong, new Date("2026-11-12T16:00:00+08:00"))).toBe("closed");
    }
    const india = { startMs: Date.parse("2026-11-12T09:15:00+05:30"), endMs: Date.parse("2026-11-12T15:30:00+05:30") };
    expect(asiaMarketSession("^NSEI", india, new Date("2026-11-12T09:14:00+05:30"))).toBe("pre");
    expect(asiaMarketSession("^NSEI", india, new Date("2026-11-12T12:00:00+05:30"))).toBe("open");
    expect(asiaMarketSession("^NSEI", india, new Date("2026-11-12T15:30:00+05:30"))).toBe("closed");
  });

  it("미국·유럽 세션은 제공처의 당일 거래 구간을 사용하고 오래된 구간은 확정하지 않는다", () => {
    const period = { startMs: Date.parse("2026-11-12T08:00:00Z"), endMs: Date.parse("2026-11-12T16:30:00Z") };
    expect(vendorCashSession(period, new Date("2026-11-12T07:59:00Z"), "Europe/London")).toBe("pre");
    expect(vendorCashSession(period, new Date("2026-11-12T08:00:00Z"), "Europe/London")).toBe("open");
    expect(vendorCashSession(period, new Date("2026-11-12T16:30:00Z"), "Europe/London")).toBe("closed");
    expect(vendorCashSession(period, new Date("2026-11-13T10:00:00Z"), "Europe/London")).toBe("unknown");
    expect(vendorCashSession(null, new Date("2026-11-14T10:00:00Z"), "Europe/London")).toBe("closed");
    const us = { startMs: Date.parse("2026-11-12T14:30:00Z"), endMs: Date.parse("2026-11-12T21:00:00Z") };
    expect(vendorCashSession(us, new Date("2026-11-13T01:00:00+09:00"), "America/New_York")).toBe("open");
  });
});
