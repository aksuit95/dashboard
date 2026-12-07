import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketLiveClosingSnapshot } from "@/lib/market/market-live";

const date = "2026-11-20";
const baselineDate = "2026-11-19";
const closeStamp = `${date}T15:30:00+09:00`;
const sources = vi.hoisted(() => ({
  fetchStocks: vi.fn(),
  fetchClosingStocks: vi.fn(),
  readPublication: vi.fn(),
  readCaps: vi.fn(),
  requestKrx: vi.fn(),
  fetchRegularCloses: vi.fn(),
}));

vi.mock("./naver-market-live", () => ({
  fetchNaverLiveStocks: sources.fetchStocks,
  fetchNaverRegularClosingStocks: sources.fetchClosingStocks,
  fetchNaverLiveIndex: async () => ({ price: null, asOf: null, points: [] }),
}));
vi.mock("./market-live-publication", () => ({ readMarketLivePublication: sources.readPublication }));
vi.mock("./sector-publication", () => ({ readSectorPublication: async () => null }));
vi.mock("./minervini", () => ({
  fetchIndexMembers: async (universe: string) => universe === "kospi200"
    ? ["005930", "000660", "035420", "035720"].map(code => ({ code, name: code })) : [],
}));
vi.mock("@/lib/valuation/market-caps", () => ({ readMarketCaps: sources.readCaps }));
vi.mock("./krx-openapi", () => ({ requestKrxOpenApi: sources.requestKrx }));
vi.mock("./market-live-regular-closes", () => ({ loadMarketLiveRegularCloses: sources.fetchRegularCloses }));

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.stubEnv("VERCEL", "1");
  const codes = ["005930", "000660", "035420", "035720"];
  sources.requestKrx.mockImplementation(async (service: string, day: string) => service === "sto/stk_bydd_trd" && day === "20261120"
    ? codes.map(code => ({ BAS_DD: day, ISU_CD: code, MKT_NM: "KOSPI", TDD_CLSPRC: "110" })) : []);
  sources.fetchRegularCloses.mockResolvedValue(new Map());
  sources.readCaps.mockResolvedValue({
    asOf: baselineDate,
    closes: Object.fromEntries(codes.map(code => [code, 100])),
    values: Object.fromEntries(codes.map(code => [code, 100_000])),
    securities: Object.fromEntries(codes.map(code => [code, { market: "KOSPI" }])),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("regular-session closing stock strength", () => {
  it("keeps a legacy unchecked capture out of closed-market prices and turnover", async () => {
    vi.setSystemTime(new Date(`${date}T15:31:00+09:00`));
    sources.readPublication.mockReturnValue({ closingSnapshot: {
      date, baselineDate, basis: "KRX_REGULAR_CLOSE", collectedAt: `${date}T15:30:08+09:00`,
      stocks: [{ code: "005930", price: 110, turnover: 5_000 }],
    } });
    const { loadMarketLiveBoard } = await import("./market-live");
    const result = await loadMarketLiveBoard();

    expect(result.state).toBe("closed");
    expect(result.buyStrengthLeaders).toEqual([]);
    expect(result.leaders).toHaveLength(4);
    expect(result.closingSnapshot).toBeUndefined();
    expect(sources.fetchStocks).not.toHaveBeenCalled();
  });

  it("lets the scheduled collector publish only rows returned by exact 15:30 verification", async () => {
    vi.setSystemTime(new Date(`${date}T15:31:00+09:00`));
    sources.fetchClosingStocks.mockResolvedValue([{ code: "005930", price: 110, volume: 50, turnover: 5_000 }]);
    const { collectMarketLiveClosingSnapshot } = await import("./market-live");
    const result = await collectMarketLiveClosingSnapshot(new Set(["000660"]));
    expect(sources.fetchClosingStocks).toHaveBeenCalledWith(["005930", "035420", "035720"], expect.objectContaining({ date }));
    expect(result).toMatchObject({ total: 4, snapshot: { date, baselineDate, verification: "KRX_1530_PRICE_VOLUME",
      stocks: [{ code: "005930", price: 110, volume: 50, turnover: 5_000, baselineClose: 100, marketCap: 100_000 }] } });
  });

  it("reuses the verified snapshot and its previous-session capitalization on a non-trading day", async () => {
    vi.setSystemTime(new Date("2026-11-21T10:00:00+09:00"));
    sources.readCaps.mockResolvedValue(null);
    const closingSnapshot: MarketLiveClosingSnapshot = {
      date, baselineDate, basis: "KRX_REGULAR_CLOSE", verification: "KRX_1530_PRICE_VOLUME", collectedAt: `${date}T15:31:00+09:00`,
      stocks: [{ code: "005930", price: 110, volume: 90, turnover: 9_000, baselineClose: 100, marketCap: 100_000 }],
    };
    sources.readPublication.mockReturnValue({ closingSnapshot });
    const { loadMarketLiveBoard } = await import("./market-live");
    const result = await loadMarketLiveBoard();

    expect(result).toMatchObject({ state: "closed", date, baselineDate });
    expect(result.buyStrengthLeaders?.[0]).toMatchObject({ code: "005930", buyStrengthPct: 9 });
    expect(sources.fetchStocks).not.toHaveBeenCalled();
  });

  it("keeps the closed-market toggle available when collection is missing", async () => {
    vi.setSystemTime(new Date(`${date}T19:00:00+09:00`));
    const { loadMarketLiveBoard } = await import("./market-live");
    const result = await loadMarketLiveBoard();
    expect(result.buyStrengthLeaders).toEqual([]);
    expect(result.leaders).toHaveLength(4);
    expect(sources.fetchStocks).not.toHaveBeenCalled();
  });

  it("uses verified regular closes for breadth while keeping turnover limited to the archived capture", async () => {
    vi.setSystemTime(new Date(`${date}T19:00:00+09:00`));
    sources.requestKrx.mockResolvedValue([]);
    sources.readPublication.mockReturnValue({ closingSnapshot: {
      date, baselineDate, basis: "KRX_REGULAR_CLOSE", verification: "KRX_1530_PRICE_VOLUME", collectedAt: `${date}T15:31:00+09:00`,
      stocks: [{ code: "005930", price: 110, volume: 90, turnover: 9_000, baselineClose: 100, marketCap: 100_000 }],
    } });
    sources.fetchRegularCloses.mockResolvedValue(new Map([
      ["000660", { price: 90, fetchedAt: `${date}T18:50:00+09:00` }],
      ["035420", { price: 100, fetchedAt: `${date}T18:50:00+09:00` }],
    ]));
    const { loadMarketLiveBoard } = await import("./market-live");
    const result = await loadMarketLiveBoard();
    expect(result.breadth).toEqual({ up: 1, flat: 1, down: 1, compared: 3, total: 4 });
    expect(result.rotationStocks.every(stock => stock.asOf === new Date(closeStamp).toISOString())).toBe(true);
    expect(result.buyStrengthLeaders?.map(stock => stock.code)).toEqual(["005930"]);
    expect(result.warnings).toContain("KRX 정규장 종가 비교 가능 3/4종목");
    expect(sources.fetchRegularCloses).toHaveBeenCalledWith(expect.objectContaining({ date }), ["000660", "035420", "035720"]);
  });
});
