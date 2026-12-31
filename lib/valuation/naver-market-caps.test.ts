import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchNaverValuationMarketCaps } from "./naver-market-caps";
import { fetchKrxDailyCloses } from "@/lib/sources/krx-daily-prices";
import { requestKrxOpenApi } from "@/lib/sources/krx-openapi";
import { fetchNaverKrxStockBatch } from "@/lib/sources/naver-market-live";
import { readNaverMarketPages } from "@/lib/sources/naver-sector-data";

vi.mock("@/lib/sources/krx-daily-prices", () => ({ fetchKrxDailyCloses: vi.fn() }));
vi.mock("@/lib/sources/krx-openapi", () => ({ requestKrxOpenApi: vi.fn() }));
vi.mock("@/lib/sources/naver-market-live", () => ({ fetchNaverKrxStockBatch: vi.fn() }));
vi.mock("@/lib/sources/naver-sector-data", () => ({ readNaverMarketPages: vi.fn() }));

const date = "2026-12-02";

function sessionQuotes(stamp: string) {
  vi.mocked(fetchNaverKrxStockBatch).mockImplementation(async codes => Object.fromEntries(codes.map(code => [code, {
    itemCode: code,
    stockEndType: "stock",
    stockExchangeType: code.startsWith("K") ? "KOSPI" : "KOSDAQ",
    marketStatus: "CLOSE",
    currencyType: "KRW",
    localTradedAt: stamp,
    currentPrice: "192000",
    countOfListedStock: "1000",
    marketValue: "192000000",
  }])));
}

describe("Naver capitalization at the KRX regular close", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requestKrxOpenApi).mockResolvedValue([]);
    vi.mocked(readNaverMarketPages).mockImplementation(async function* (market) {
      yield Array.from({ length: 500 }, (_, index) => ({
        itemCode: (market === "KOSPI" ? "K" : "Q") + String(index).padStart(5, "0"),
        stockEndType: "stock",
        stockName: String(index),
        stockExchangeType: { name: market },
      }));
    });
    vi.mocked(fetchKrxDailyCloses).mockResolvedValue([{ date, close: 195500 }]);
  });

  it("uses same-day listed shares and the daily regular close even after prices change", async () => {
    sessionQuotes(date + "T20:20:23+09:00");
    const snapshot = await fetchNaverValuationMarketCaps(date);
    expect(snapshot.closes.K00000).toBe(195500);
    expect(snapshot.values.K00000).toBe(195500000);
  });

  it("recovers shares from dated raw fields when bulk quotes fail, never using their price", async () => {
    vi.mocked(fetchNaverKrxStockBatch).mockResolvedValue({});
    vi.mocked(readNaverMarketPages).mockImplementation(async function* (market) {
      yield Array.from({ length: 500 }, (_, index) => ({
        itemCode: (market === "KOSPI" ? "K" : "Q") + String(index).padStart(5, "0"),
        stockEndType: "stock", stockName: String(index), marketStatus: "OPEN",
        stockExchangeType: { name: market, code: market === "KOSPI" ? "KS" : "KQ", zoneId: "Asia/Seoul" },
        localTradedAt: date + "T16:20:00+09:00", closePriceRaw: 192000, marketValueRaw: 192000000,
      }));
    });
    const result = await fetchNaverValuationMarketCaps(date);
    expect(result.values.K00000).toBe(195500000);
    vi.mocked(fetchKrxDailyCloses).mockResolvedValue([{ date: "2026-12-01", close: 100 }]);
    await expect(fetchNaverValuationMarketCaps(date)).rejects.toThrow("0/500");
  });

  it("repairs missing quotes only when the dated KRX row matches the regular close", async () => {
    sessionQuotes(date + "T16:00:00+09:00");
    vi.mocked(fetchKrxDailyCloses).mockRejectedValueOnce(new Error("timeout")).mockRejectedValueOnce(new Error("timeout"));
    vi.mocked(requestKrxOpenApi).mockResolvedValue([
      { ISU_CD: "K00000", MKT_NM: "KOSPI", LIST_SHRS: "1000", TDD_CLSPRC: "195500", MKTCAP: "195500000" },
      { ISU_CD: "K00001", MKT_NM: "KOSPI", LIST_SHRS: "1000", TDD_CLSPRC: "196000", MKTCAP: "196000000" },
    ]);
    const snapshot = await fetchNaverValuationMarketCaps(date);
    expect(requestKrxOpenApi).toHaveBeenCalledWith("sto/stk_bydd_trd", "20261202");
    expect(snapshot.values.K00000).toBe(195500000);
    expect(snapshot.values.K00001).toBeNull();
  });

  it("rejects shares quoted on a different trading date", async () => {
    sessionQuotes("2026-12-03T16:00:00+09:00");
    await expect(fetchNaverValuationMarketCaps(date)).rejects.toThrow("0/500");
    expect(fetchKrxDailyCloses).not.toHaveBeenCalled();
  });
});
