import { describe, expect, it } from "vitest";
import { naverRegularMarketCap } from "./naver-sector-data";
import { matchingCaps, parseSectorCaps } from "./sector-market-caps";
const rows = Array.from({length: 10}, (_, i) => ({ ISU_SRT_CD: String(i).padStart(6, "0"), MKT_ID: "STK", TDD_CLSPRC: "100", MKTCAP: "1,000", LIST_SHRS: "10" }));
describe("KRX 시가총액", () => {
  it("종가·상장주식수와 시총을 검증하고 같은 날 같은 종가만 연결한다", () => {
    const parsed = parseSectorCaps({OutBlock_1: rows}, "STK");
    expect(matchingCaps([{code: "000000", price: 100}, {code: "000001", price: 101}], parsed)).toEqual({"000000": 1000});
    expect(() => parseSectorCaps({OutBlock_1: rows.map(r => ({...r, MKT_ID: "KSQ"}))}, "STK")).toThrow();
    expect(() => parseSectorCaps({OutBlock_1: rows.map(r => ({...r, MKTCAP: "999"}))}, "STK")).toThrow();
  });
});

describe("네이버 시총의 KRX 정규장 환산", () => {
  const naver = {
    stockEndType: "stock", marketStatus: "CLOSE",
    stockExchangeType: { name: "KOSPI", code: "KS", zoneId: "Asia/Seoul" },
    localTradedAt: "2026-11-30T20:20:23+09:00",
    closePriceRaw: "191100", marketValueRaw: "1117223841988800",
  };

  it("장후 시세에서 정확한 주식 수를 분리하고 KRX 종가로 시총을 계산한다", () => {
    expect(naverRegularMarketCap(naver, "KOSPI", "2026-11-30", 191700)).toEqual({
      close: 191700, cap: 191700 * 5846278608,
    });
  });

  it("다른 날짜·시장과 반올림 시총, 수능일 마감 전 자료를 거절한다", () => {
    expect(naverRegularMarketCap(naver, "KOSPI", "2026-11-27", 179100)).toBeNull();
    expect(naverRegularMarketCap(naver, "KOSDAQ", "2026-11-30", 191700)).toBeNull();
    expect(naverRegularMarketCap({ ...naver, marketValueRaw: "1117223841988801" }, "KOSPI", "2026-11-30", 191700)).toBeNull();
    expect(naverRegularMarketCap({ ...naver, localTradedAt: "2026-11-19T16:00:00+09:00" }, "KOSPI", "2026-11-19", 191700)).toBeNull();
  });
});
