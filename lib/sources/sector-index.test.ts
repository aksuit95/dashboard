import { describe, expect, it } from "vitest";
import { indexPeriodReturns, parseIndexHistory, parseNaverSectorIndex, type IndexPublication } from "./sector-index";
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

describe("선택 기간의 KRX 지수 등락률", () => {
  const dates = Array.from({ length: 420 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)))
    .filter(date => date.getUTCDay() !== 0 && date.getUTCDay() !== 6)
    .map(date => date.toISOString().slice(0, 10));
  const payload = dates.map((date, i) => row(date, String(1000 + i))).reverse();
  const series = parseIndexHistory({ output: payload }, dates.at(-1)!, dates);
  const data: IndexPublication = {
    version: 1, exchange: "KRX", source: "NAVER_KRX_INDEX", priceTime: "15:30 KST",
    fetchedAt: "2026-02-25T07:00:00Z", sessions: dates, series: { kospi200: series, kosdaq150: series },
  };
  const selected = 275;
  const asOf = dates[selected];

  it.each(["kospi200", "kosdaq150"] as const)("%s의 과거 선택일에서 5일·252일 전 거래일과 비교한다", universe => {
    const returns = indexPeriodReturns(data, universe, asOf);
    expect(returns["1w"]?.previousDate).toBe(dates[selected - 5]);
    expect(returns["1w"]?.change).toBeCloseTo((1275 / 1270 - 1) * 100);
    expect(returns["1y"]?.previousDate).toBe(dates[selected - 252]);
    expect(returns["1y"]?.change).toBeCloseTo((1275 / 1023 - 1) * 100);
  });

  it("기간에 해당하는 종가가 비어 있으면 다른 거래일의 값으로 대체하지 않는다", () => {
    const withGap = { ...series };
    delete withGap[dates[selected - 5]];
    const returns = indexPeriodReturns({ ...data, series: { ...data.series, kospi200: withGap } }, "kospi200", asOf);
    expect(returns["1w"]).toBeUndefined();
    expect(returns["1y"]).toBeDefined();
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

  it("검증된 과거 종가로 이력 결측을 보완하되 당일 종가는 직접 확인한다", () => {
    const archived = { [dates[0]]: 1160, [dates[1]]: 1198.25, [dates[2]]: 1245.96 };
    const data = parseNaverSectorIndex("kosdaq150", basic, [history[0]], dates[2], dates, {}, archived);
    expect(data[dates[2]].previousDate).toBe(dates[1]);
    expect(data[dates[1]].close).toBe(1198.25);
    expect(() => parseNaverSectorIndex("kosdaq150", basic, [history[1]], dates[2], dates, {}, archived)).toThrow();
  });

  it("다른 지수, 장중 값과 이전 거래일 종가 불일치를 거절한다", () => {
    expect(() => parseNaverSectorIndex("kospi200", basic, history, dates[2], dates, saved)).toThrow();
    expect(() => parseNaverSectorIndex("kosdaq150", { ...basic, marketStatus: "OPEN" }, history, dates[2], dates, saved)).toThrow();
    expect(() => parseNaverSectorIndex("kosdaq150", basic, [history[0], { ...history[1], closePrice: "1200" }], dates[2], dates, saved)).toThrow();
  });
});
