import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectDatedRadarUniverse } from "./collection";
import { collectNaverStockRadar } from "./naver-publication";
import { radarHistoryLength } from "./krx";
import { fetchKrxDailyCloses } from "@/lib/sources/krx-daily-prices";
import { krxClient } from "@/lib/sources/krx-client";
import { KrxOpenApiNoDataError, requestKrxOpenApi } from "@/lib/sources/krx-openapi";
import type { RadarSnapshot } from "./model";

vi.mock("@/lib/financials/source", () => ({ atomicJson: vi.fn() }));
vi.mock("@/lib/sources/krx-client", () => ({ krxClient: { query: vi.fn() } }));
vi.mock("@/lib/sources/krx-daily-prices", () => ({ fetchKrxDailyCloses: vi.fn(), fetchKrxDailyObservations: vi.fn() }));
vi.mock("@/lib/sources/krx-openapi", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/sources/krx-openapi")>()),
  requestKrxOpenApi: vi.fn(),
}));

const date = "2026-12-02";
const previousDate = "2026-12-01";
const markets = ["KOSPI", "KOSDAQ"] as const;
const benchmarks = { KOSPI: new Map([[date, 100]]), KOSDAQ: new Map([[date, 100]]) };

function listing(code: string, market: typeof markets[number], listedOn = "2020/01/01") {
  return { ISU_SRT_CD: code, MKT_TP_NM: market, ISU_ABBRV: code, LIST_DD: listedOn, SECUGRP_NM: "주권", KIND_STKCERT_TP_NM: "보통주" };
}

function quotes(market: typeof markets[number]) {
  const benchmark = market === "KOSPI" ? "005930" : "086520";
  const prefix = market === "KOSPI" ? "P" : "Q";
  return [benchmark, ...Array.from({ length: 99 }, (_, i) => prefix + String(i).padStart(5, "0"))].map(code => ({
    ISU_SRT_CD: code, MKT_NM: market, MKT_ID: market === "KOSPI" ? "STK" : "KSQ",
    TDD_CLSPRC: "100", LIST_SHRS: "1000", MKTCAP: "100000",
    ACC_TRDVAL: "1000", ACC_TRDVOL: "10", CMPPREVDD_PRC: "0", FLUC_RT: "0",
  }));
}

function webResponses({ omit = false } = {}) {
  vi.mocked(krxClient.query).mockImplementation(async (bld, { mktId, trdDd }) => {
    const market = mktId === "STK" ? "KOSPI" : "KOSDAQ";
    const daily = quotes(market);
    if (bld === "MDCSTAT01501") {
      expect(trdDd).toBe("20261202");
      return { OutBlock_1: daily };
    }
    expect(bld).toBe("MDCSTAT01901");
    const listed = (omit && market === "KOSDAQ" ? daily.slice(0, -1) : daily)
      .map(row => listing(row.ISU_SRT_CD, market));
    return { OutBlock_1: [...listed, listing(market === "KOSPI" ? "P99999" : "Q99999", market, "2026/12/03")] };
  });
}

describe("delayed radar listing refresh", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T08:30:00+09:00"));
    vi.mocked(requestKrxOpenApi).mockRejectedValue(new KrxOpenApiNoDataError("목록이 아직 없습니다"));
    vi.mocked(fetchKrxDailyCloses).mockResolvedValue([{ date, close: 100 }]);
  });

  afterEach(() => vi.useRealTimers());

  it("matches the requested trading day's listings after midnight, excluding newer listings", async () => {
    webResponses();
    const companyList = await collectDatedRadarUniverse(date, benchmarks);
    expect(companyList).toHaveLength(200);
    expect(companyList.some(row => row.code.endsWith("99999"))).toBe(false);
  });

  it("rejects the fallback when the current master omits a security traded on the requested date", async () => {
    webResponses({ omit: true });
    await expect(collectDatedRadarUniverse(date, benchmarks)).rejects.toThrow("종목기본정보 1종목 누락");
  });

  it("updates the listing date without replacing saved prices if the verified universe is identical", async () => {
    webResponses();
    const calendar = Array.from({ length: radarHistoryLength + 40 }, (_, i) =>
      new Date(Date.parse(date) - i * 86400000).toISOString().slice(0, 10))
      .filter(day => day !== "2026-11-19").slice(0, radarHistoryLength).reverse();
    vi.mocked(fetchKrxDailyCloses).mockImplementation(async (_code, _day, _fetch, count) =>
      (count === 1 ? [date] : calendar).map(date => ({ date, close: 100 })));
    const saved: RadarSnapshot = {
      version: 2, exchange: "KRX", priceBasis: "KRX_REGULAR_CLOSE_1530", priceTime: "15:30 KST",
      asOf: date, universeAsOf: previousDate, fetchedAt: "2026-12-02T10:00:00Z", source: "NAVER_KRX_CLOSE",
      dates: calendar, series: {},
      rows: markets.flatMap(market => quotes(market).map(row => ({
        code: row.ISU_SRT_CD, name: row.ISU_SRT_CD, market, close: 100, marketCap: 100000, turnover: 1000,
        metrics: { "1m": null, "3m": null, "52w": null },
      }))),
    };
    await expect(collectNaverStockRadar(date, saved, true)).resolves.toEqual({ ...saved, universeAsOf: date });
  });
});
