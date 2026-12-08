import { describe, expect, it } from "vitest";
import { performanceStatus, performanceTargets, returnsFromRecommendation, summarizePerformance } from "./recommendation-performance";

const basis = "2026-12-04";
const asOf = "2026-12-08";
const targets = performanceTargets(basis, asOf);
const observation = (date: string, close: number | null, reference: number | null) =>
  ({ date, close, reference, volume: null, turnover: null });
const anchor = observation(basis, 100, null);

describe("저장 순위의 KRX 종가 후속 성과", () => {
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
});
