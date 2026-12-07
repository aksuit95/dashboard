import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPrices } from "./prices";
import { fetchKrxDailyObservations } from "@/lib/sources/krx-daily-prices";
import { readMarketLiveRotationFrame } from "@/lib/sources/market-live-archive";
import { closingActivity } from "./closing-activity";

vi.mock("@/lib/stock-radar/publication", () => ({ readStockRadar: async () => null }));
vi.mock("@/lib/stock-returns/publication", () => ({ readStockReturns: async () => null }));
vi.mock("@/lib/valuation/market-caps", () => ({ readMarketCaps: async () => null }));
vi.mock("@/lib/sources/market-live-archive", () => ({ readMarketLiveRotationFrame: vi.fn(() => null) }));
vi.mock("@/lib/sources/krx-daily-prices", () => ({ fetchKrxDailyObservations: vi.fn() }));
vi.mock("./closing-activity", async importOriginal => ({
  ...await importOriginal<typeof import("./closing-activity")>(),
  closingActivity: vi.fn(() => null),
}));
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
    const stock = board.stocks.find(stock => stock.code === "005930");
    expect(stock).toMatchObject({ close: 95, previous: 100, reference: 100 });
    expect(stock?.turnover).toBeUndefined();
    expect(board.stocks.find(stock => stock.code === "000660")?.close).toBeUndefined();
    expect(readMarketLiveRotationFrame).not.toHaveBeenCalledWith("2026-12-07", expect.anything(), expect.anything(), expect.anything());
  });

  it("keeps the 15:30 price missing on the special 16:30 session", async () => {
    vi.stubEnv("KRX_API_KEY", "");
    const board = await loadPrices("2026-11-19", new Date("2026-11-20T08:45:00+09:00"));
    expect(board.verified).toBe(0);
    expect(fetchKrxDailyObservations).not.toHaveBeenCalled();
  });

  it("uses matching closing captures and retains only verified turnover history", async () => {
    vi.stubEnv("KRX_API_KEY", "");
    vi.mocked(closingActivity).mockImplementation((date, baselineDate) => {
      const price = { "2026-12-02": 97, "2026-12-03": 100, "2026-12-04": 95 }[date as "2026-12-02"];
      return price ? { date, baselineDate: baselineDate!, collectedAt: `${date}T15:31:00+09:00`, basis: "KRX_REGULAR_CLOSE",
        verification: "KRX_1530_PRICE_VOLUME",
        stocks: [{ code: "005930", price, volume: 20_000, turnover: date === "2026-12-04" ? 3e9 : 1e9 }] } : null;
    });
    const board = await loadPrices("2026-12-04", new Date("2026-12-07T08:45:00+09:00"));
    expect(board.stocks.find(stock => stock.code === "005930")).toMatchObject({
      close: 95, previous: 100, turnover: 3e9, priorTurnovers: [1e9, 1e9],
    });
  });

  it("retains previously compared prices through a scheduled retry with no source response", async () => {
    vi.stubEnv("KRX_API_KEY", "");
    vi.mocked(fetchKrxDailyObservations).mockRejectedValue(new Error("unavailable"));
    const saved = new Map<string, Record<string, [number, number]>>([
      ["2026-12-04", { "005930": [100, 95], "000660": [200, 210] }],
    ]);
    const board = await loadPrices("2026-12-04", new Date("2026-12-07T08:45:00+09:00"), saved);
    expect(board.verified).toBe(2);
    expect(board.stocks.find(stock => stock.code === "005930")).toMatchObject({ close: 95, previous: 100, reference: 100 });
    expect(fetchKrxDailyObservations).not.toHaveBeenCalled();
  });
});
