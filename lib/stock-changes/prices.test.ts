import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPrices } from "./prices";
import { fetchKrxDailyObservations } from "@/lib/sources/krx-daily-prices";
import { readMarketLiveRotationFrame } from "@/lib/sources/market-live-archive";

vi.mock("@/lib/stock-radar/publication", () => ({ readStockRadar: async () => null }));
vi.mock("@/lib/stock-returns/publication", () => ({ readStockReturns: async () => null }));
vi.mock("@/lib/valuation/market-caps", () => ({ readMarketCaps: async () => null }));
vi.mock("@/lib/sources/market-live-archive", () => ({ readMarketLiveRotationFrame: vi.fn(() => null) }));
vi.mock("@/lib/sources/krx-daily-prices", () => ({ fetchKrxDailyObservations: vi.fn() }));
vi.mock("@/lib/sources/sector-publication", () => ({
  readSectorPublication: async () => ({
    snapshots: { kospi200: { "2026-12-02": { fetchedAt: "2026-12-02T07:00:00Z", rows: [
      { code: "005930", name: "삼성전자", sector: "반도체", price: 97 },
      { code: "000660", name: "SK하이닉스", sector: "반도체", price: 190 },
    ] } } },
  }),
}));

const observation = (date: string, close: number, reference: number) => ({ date, close, reference, volume: 1000, turnover: 1e9 });

afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe("premarket close selection", () => {
  it("fills exact dates from explicit KRX closes when publications are behind and omits unverified turnover", async () => {
    vi.stubEnv("KRX_API_KEY", "");
    vi.mocked(fetchKrxDailyObservations).mockImplementation(async code => {
      if (code !== "005930") throw new Error("unavailable");
      return [observation("2026-12-03", 100, 97), observation("2026-12-04", 95, 100)];
    });
    const board = await loadPrices("2026-12-04", new Date("2026-12-07T08:45:00+09:00"));
    expect(board.previous).toBe("2026-12-03");
    expect(board.verified).toBe(1);
    expect(board.stocks.find(stock => stock.code === "005930")).toMatchObject({ close: 95, previous: 100, reference: 100, turnover: undefined });
    expect(board.stocks.find(stock => stock.code === "000660")?.close).toBeUndefined();
    expect(readMarketLiveRotationFrame).not.toHaveBeenCalledWith("2026-12-07", expect.anything(), expect.anything(), expect.anything());
  });

  it("keeps the 15:30 price missing on the special 16:30 session", async () => {
    vi.stubEnv("KRX_API_KEY", "");
    const board = await loadPrices("2026-11-19", new Date("2026-11-20T08:45:00+09:00"));
    expect(board.verified).toBe(0);
    expect(fetchKrxDailyObservations).not.toHaveBeenCalled();
  });
});
