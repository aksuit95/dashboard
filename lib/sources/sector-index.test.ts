import { describe, expect, it } from "vitest";
import { parseIndexHistory, parseNaverSectorIndex } from "./sector-index";
const sessions = ["2026-11-09", "2026-11-10", "2026-11-11"];
const row = (date: string, close: string) => ({ TRD_DD: date, CLSPRC_IDX: close });
describe("KRX 지수 일간 등락률", () => {
  it("공통 전 거래일 종가로 계산한다", () => {
    const p = parseIndexHistory({ output: [row("2026/11/11", "1,100.00"), row("2026/11/10", "1,000.00")] }, "2026-11-11", sessions);
    expect(p["2026-11-11"].change).toBeCloseTo(10);
    expect(p["2026-11-11"].previousDate).toBe("2026-11-10");
  });
  it("수능일 16:30과 다음 거래일 15:30 종가 시각을 각각 기록한다", () => {
    const dates = ["2026-11-18", "2026-11-19", "2026-11-20"];
    const p = parseIndexHistory({ output: [row("2026/11/20", "1050"), row("2026/11/19", "1100"), row("2026/11/18", "1000")] }, "2026-11-20", dates);
    expect(p["2026-11-19"].priceTime).toBe("16:30 KST");
    expect(p["2026-11-20"].priceTime).toBe("15:30 KST");
  });
  it("중간 거래일이 빠지면 다른 날짜로 대체하지 않는다", () => {
    const p = parseIndexHistory({ output: [row("2026/11/11", "1100"), row("2026/11/09", "1000")] }, "2026-11-11", sessions);
    expect(p["2026-11-11"]).toBeUndefined();
  });
  it("최신 종가 누락과 중복일을 거절한다", () => {
    expect(() => parseIndexHistory({ output: [row("2026/11/10", "1100"), row("2026/11/09", "1000")] }, "2026-11-11", sessions)).toThrow();
    expect(() => parseIndexHistory({ output: [row("2026/11/11", "1100"), row("2026/11/11", "1000")] }, "2026-11-11", sessions)).toThrow();
  });
});

describe("네이버 KRX 현물 지수 종가", () => {
  const dates = ["2026-11-26", "2026-11-27", "2026-11-30"];
  const basic = {
    itemCode: "KQI150", stockEndType: "index", stockName: "코스닥 150", marketStatus: "CLOSE",
    localTradedAt: "2026-11-30T20:15:00+09:00", closePrice: "1,245.96",
    stockExchangeType: { code: "KQ", zoneId: "Asia/Seoul", endTime: "1530" },
  };
  const history = [
    { localTradedAt: dates[2], closePrice: "1,245.96" },
    { localTradedAt: dates[1], closePrice: "1,198.25" },
  ];
  const saved = {
    [dates[1]]: { priceTime: "15:30 KST" as const, close: 1198.25, previousDate: dates[0], previousClose: 1088.37, change: 10.1 },
  };

  it("같은 KRX 거래일의 직접 지수 종가로 등락률을 계산한다", () => {
    const data = parseNaverSectorIndex("kosdaq150", basic, history, dates[2], dates, saved);
    expect(data[dates[2]]).toMatchObject({ close: 1245.96, previousDate: dates[1], previousClose: 1198.25, priceTime: "15:30 KST" });
    expect(data[dates[2]].change).toBeCloseTo(3.98, 2);
  });

  it("다른 지수, 장중 값과 이전 거래일 종가 불일치를 거절한다", () => {
    expect(() => parseNaverSectorIndex("kospi200", basic, history, dates[2], dates, saved)).toThrow();
    expect(() => parseNaverSectorIndex("kosdaq150", { ...basic, marketStatus: "OPEN" }, history, dates[2], dates, saved)).toThrow();
    expect(() => parseNaverSectorIndex("kosdaq150", basic, [history[0], { ...history[1], closePrice: "1200" }], dates[2], dates, saved)).toThrow();
  });
});
