import { describe, expect, it, vi } from "vitest";
import { loadContrarianPerformance, loadRecommendationPerformance, performanceStatus, performanceTargets, returnsFromRecommendation, summarizePerformance } from "./recommendation-performance";
import type { RecommendationHistory } from "./recommendation-history";

const basis = "2026-12-04";
const asOf = "2026-12-08";
const targets = performanceTargets(basis, asOf);
const observation = (date: string, close: number | null, reference: number | null) =>
  ({ date, close, reference, volume: null, turnover: null });
const anchor = observation(basis, 100, null);

describe("저장 순위의 KRX 종가 후속 성과", () => {
  it("하루 순위가 없는 복원일에도 추천일 종가부터 1·5·20일을 계산한다", async () => {
    const prices = [observation("2026-11-02", 100, 97), observation("2026-11-03", 101, 100),
      observation("2026-11-09", 105, 101), observation("2026-11-30", 120, 105)];
    const result = await loadContrarianPerformance("2026-11-02", ["005930", "000660"],
      new Date("2026-12-16T18:00:00+09:00"), async code => code === "005930" ? prices : []);
    expect(result?.basis).toBe("2026-11-02");
    const values = result?.byCode.get("005930");
    expect(values?.day1).toBeCloseTo(1);
    expect(values?.day5).toBeCloseTo(5);
    expect(values?.day20).toBeCloseTo(20);
    expect(result?.byCode.get("000660")?.day1).toBeNull();
  });
  it("주말과 휴장을 거래일에서 제외한다", () => {
    expect(targets).toEqual({ day1: "2026-12-07", day5: "2026-12-11", day20: "2027-01-06", latest: asOf });
  });

  it("정해진 날짜의 가격만 사용하고 마감 대기와 종가 결측을 구분한다", () => {
    const values = returnsFromRecommendation(basis, 100, asOf, targets, [
      anchor, observation("2026-12-07", null, null), observation(asOf, 106, 100),
      observation("2026-12-09", 120, 106),
    ]);
    expect(values).toMatchObject({ day1: null, day5: null, day20: null });
    expect(values.latest).toBeCloseTo(6);
    const data = { asOf, targets, byCode: new Map([["005930", values]]) };
    expect(performanceStatus("day1", basis, data)).toBe("종가 결측");
    expect(performanceStatus("day5", basis, data)).toBe("마감 대기");
    expect(summarizePerformance(["005930", "000660"], "latest", data.byCode)).toMatchObject({ count: 1, up: 1, down: 0 });
  });

  it("저장 종가가 다르거나 기준가격이 바뀐 이후의 수익률을 지어내지 않는다", () => {
    const rows = [anchor, observation("2026-12-07", 105, 100), observation(asOf, 51, 52)];
    const values = returnsFromRecommendation(basis, 100, asOf, targets, rows);
    expect(values.day1).toBeCloseTo(5);
    expect(values.latest).toBeNull();
    expect(returnsFromRecommendation(basis, 99, asOf, targets, rows).day1).toBeNull();
  });

  it("선정일에 고정한 종목의 중앙값을 사용하고 기간별 확인 비율이 부족하면 집계를 보류한다", async () => {
    const basisStocks = [1, 2, 3, 4, 5, 6, 7].map(i => ({ code: String(i).padStart(6, "0"), close: 100 }));
    const snapshot: RecommendationHistory = {
      version: 1, exchange: "KRX", priceTime: "15:30 KST", date: basis, previous: "2026-12-03",
      capturedAt: "2026-12-04T17:00:00+09:00", savedAt: "2026-12-04T17:30:00+09:00", reconstructed: false, streakAvailable: false, compared: 200,
      recommendations: { buy: [{
        rank: 1, side: "buy", score: 30, previousScore: 0, scoreChange: 30, supportCount: 2, reasons: [],
        stock: { code: basisStocks[0].code, name: "구성 종목", market: "KOSPI", close: 100, change: 5 },
      }], sell: [] },
      sectorLeadership: {
        date: basis, previous: "2026-12-03", members: 200, compared: 200, classifications: { kospi200: basis, kosdaq150: basis },
        leaders: [{
          sector: "운송/물류", score: 60, move: 3, relativeMove: 2, rising: 7, compared: 7, members: 7,
          turnoverMultiple: null, turnoverCompared: 0, radarChange: 5, basisStocks,
        }],
      },
    };
    const closes = [90, 100, 101, 102, 103, 120, 130];
    const fetcher = vi.fn(async (code: string, from: string, through: string) => {
      expect(from).toBe(basis);
      expect(through).toBe(code === basisStocks[0].code ? "2026-12-14" : "2026-12-11");
      const index = basisStocks.findIndex(stock => stock.code === code);
      const day1 = closes[index];
      return [anchor, observation("2026-12-07", day1, 100),
        ...(index < 4 ? [observation("2026-12-11", 105, day1)] : [])];
    });
    const performance = await loadRecommendationPerformance(snapshot, new Date("2026-12-14T18:00:00+09:00"), fetcher);
    const sector = performance?.bySector.get("운송/물류");
    expect(fetcher).toHaveBeenCalledTimes(7);
    expect(sector?.total).toBe(7);
    expect(sector?.periods.day1.median).toBeCloseTo(2);
    expect(sector?.periods.day5).toMatchObject({ median: null, count: 4 });
    expect(sector?.periods.day20).toMatchObject({ median: null, count: 0 });
    fetcher.mockClear();
    const beforeFirstClose = await loadRecommendationPerformance(snapshot, new Date("2026-12-07T10:00:00+09:00"), fetcher);
    expect(beforeFirstClose?.bySector.get("운송/물류")?.periods.day1.median).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
