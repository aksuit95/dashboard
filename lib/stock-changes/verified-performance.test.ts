import { describe, expect, it, vi } from "vitest";
import { collectVerifiedPerformance, verificationSchedule } from "./verified-performance";
import type { VerifiedPublication } from "./verified-publication";

const publishedAt = "2026-12-08T18:00:00+09:00";
const transport = {
  version: 1, period: "1", date: "2026-12-08", commit: "a".repeat(40), publishedAt,
  recommendations: {
    buy: [
      { rank: 1, code: "005930", name: "코스피 종목", market: "KOSPI" },
      { rank: 2, code: "000660", name: "종가 결측 종목", market: "KOSPI" },
      { rank: 3, code: "000001", name: "시장 미확인 종목", market: null },
    ],
    sell: [{ rank: 1, code: "247540", name: "코스닥 종목", market: "KOSDAQ" }],
  },
} as const;
const publication: VerifiedPublication = {
  ...transport,
  recommendations: { buy: [...transport.recommendations.buy], sell: [...transport.recommendations.sell] },
};
const observation = (date: string, close: number | null, reference: number | null) =>
  ({ date, close, reference, volume: null, turnover: null });

describe("최초 공개 이후 성과 검증", () => {
  it("공개 시각 직후의 15:30을 선택하고 이후 KRX 거래일을 고정한다", () => {
    expect(verificationSchedule("2026-12-08T15:29:59+09:00").entry).toBe("2026-12-08");
    expect(verificationSchedule("2026-12-08T06:30:00Z").entry).toBe("2026-12-09");
    expect(verificationSchedule("2026-12-09T16:36:02+09:00")).toEqual({
      entry: "2026-12-10", targets: { day1: "2026-12-11", day5: "2026-12-17", day20: "2027-01-12" },
    });
    expect(verificationSchedule("2026-12-24T18:00:00+09:00")).toEqual({
      entry: "2026-12-28", targets: { day1: "2026-12-29", day5: "2027-01-06", day20: "2027-01-27" },
    });
    expect(verificationSchedule("2026-12-08T15:30:00").entry).toBeNull();
    expect(verificationSchedule("2026-12-30T18:00:00+09:00").entry).toBe("2027-01-04");
    expect(verificationSchedule("2027-01-04T14:00:00+09:00").entry).toBe("2027-01-04");
    expect(verificationSchedule("2027-01-04T18:00:00+09:00").entry).toBe("2027-01-05");
  });

  it("16:30 특별일은 기준에서 건너뛰고 목표 거래일이면 결측 슬롯을 남긴다", async () => {
    expect(verificationSchedule("2026-11-18T18:00:00+09:00").entry).toBe("2026-11-20");
    const special = { ...publication, date: "2026-11-17", publishedAt: "2026-11-17T18:00:00+09:00" };
    const loadStocks = vi.fn(async () => []);
    const loadMarket = vi.fn(async () => []);
    const result = await collectVerifiedPerformance(special, new Date("2026-11-19T18:00:00+09:00"), loadStocks, loadMarket);
    expect(result.entry).toBe("2026-11-18");
    expect(result.targets.day1).toBe("2026-11-19");
    expect(result.targets.day5).toBe("2026-11-25");
    expect(result.rows).toEqual({});
    expect(loadStocks).not.toHaveBeenCalled();
    expect(loadMarket).not.toHaveBeenCalled();
  });

  it("정확한 시작·종료일 종가를 같은 KRX 시장 지수와 짝지어 초과수익률을 계산한다", async () => {
    const loadStocks = vi.fn(async (code: string, from: string, through: string) => {
      expect(from).toBe("2026-12-09");
      expect(through).toBe("2026-12-10");
      if (code === "005930") return [observation(from, 100, 70), observation(through, 110, 100)];
      if (code === "000660") return [observation(from, 100, 70), observation("2026-12-11", 110, 100)];
      return [observation(from, 200, 180), observation(through, 190, 200)];
    });
    const loadMarket = vi.fn(async (market: string) => [
      { date: "2026-12-08", value: 600 }, { date: "2026-12-09", value: 1000 },
      { date: "2026-12-10", value: market === "KOSPI" ? 1020 : 1040 },
    ]);
    const result = await collectVerifiedPerformance(publication, new Date("2026-12-10T15:30:00+09:00"), loadStocks, loadMarket);
    expect(result.rows["005930"].day1?.stock).toBeCloseTo(10);
    expect(result.rows["005930"].day1?.market).toBeCloseTo(2);
    expect(result.rows["005930"].day1?.excess).toBeCloseTo(8);
    expect(result.rows["247540"].day1?.excess).toBeCloseTo(-9);
    expect(result.rows["005930"].day5).toBeUndefined();
    expect(result.rows["000660"]).toBeUndefined();
    expect(result.rows["000001"]).toBeUndefined();
    expect(loadMarket).toHaveBeenCalledTimes(2);
    expect(loadStocks).toHaveBeenCalledTimes(3);
  });

  it("마감 전·비교 지수 결측에는 종목을 조회하지 않고 시장가 조정 불연속은 제외한다", async () => {
    const emptyMarket = vi.fn(async () => []);
    const discontinuous = vi.fn(async () => [
      observation("2026-12-09", 100, 99), observation("2026-12-10", 51, 50),
    ]);
    const validMarket = vi.fn(async () => [{ date: "2026-12-09", value: 1000 }, { date: "2026-12-10", value: 1000 }]);
    const beforeClose = await collectVerifiedPerformance(publication, new Date("2026-12-10T15:29:59+09:00"), discontinuous, validMarket);
    expect(beforeClose.rows).toEqual({});
    expect(validMarket).not.toHaveBeenCalled();
    const now = new Date("2026-12-10T18:00:00+09:00");
    expect((await collectVerifiedPerformance(publication, now, discontinuous, emptyMarket)).rows).toEqual({});
    expect(discontinuous).not.toHaveBeenCalled();
    expect((await collectVerifiedPerformance(publication, now, discontinuous, validMarket)).rows).toEqual({});
    expect(discontinuous).toHaveBeenCalledTimes(3);
  });

  it("동일한 공개본의 이미 확인된 값을 재조회 실패에도 유지한다", async () => {
    const { entry, targets } = verificationSchedule(publishedAt);
    const previous = {
      version: 1 as const, period: publication.period, date: publication.date, commit: publication.commit, entry, targets,
      rows: { "005930": { day1: { stock: 3, market: 1, excess: 2 } } },
    };
    const failedMarket = vi.fn(async () => { throw new Error("source unavailable"); });
    const failedStocks = vi.fn(async () => { throw new Error("source unavailable"); });
    const now = new Date("2026-12-17T16:00:00+09:00");
    const repeated = await collectVerifiedPerformance(publication, now, failedStocks, failedMarket, previous);
    expect(repeated.rows).toEqual(previous.rows);
    const otherRevision = await collectVerifiedPerformance(publication, now, failedStocks, failedMarket, { ...previous, commit: "b".repeat(40) });
    expect(otherRevision.rows).toEqual({});
  });
});
