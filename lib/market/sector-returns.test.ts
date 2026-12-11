import { describe, expect, it } from "vitest";
import { classifySector } from "@/config/sectors";
import { calculateReturns, previousYearEndSession, summarizeSectors, returnPeriods, type SectorStock } from "./sector-returns";

describe("섹터별 기간 수익률", () => {
  it("YTD는 해당 연도의 전년 마지막 거래일 종가만 사용한다", () => {
    const dates = ["2025-12-29", "2025-12-30", "2026-01-02", "2026-01-05"];
    const base = previousYearEndSession(dates, dates[3]);
    const bars = dates.map((date, i) => ({ date, close: 90 + i * 10 }));
    expect(base).toBe("2025-12-30");
    expect(calculateReturns(bars, base).ytd).toBeCloseTo(20);
    expect(calculateReturns(bars.filter(bar => bar.date !== base), base).ytd).toBeNull();
  });
  it("최근 종가와 각 기간 전 종가를 비교하고 경계의 부족 이력을 결측 처리한다", () => {
    const bars = Array.from({ length: 253 }, (_, i) => ({ close: 100 + i }));
    const result = calculateReturns(bars);
    for (const p of returnPeriods) expect(result[p.id]).toBeCloseTo((352 / (352 - p.days) - 1) * 100);
    expect(calculateReturns(bars.slice(1))["1y"]).toBeNull();
    expect(calculateReturns([{ close: 100 }])["1d"]).toBeNull();
    expect(calculateReturns([{ close: 0 }, { close: 100 }])["1d"]).toBeNull();
    expect(calculateReturns([])["1d"]).toBeNull();
  });
  it("섹터를 종목별 단순평균으로 계산하고 결측만 제외하여 유효 종목 수를 제공한다", () => {
    const stock = (code: string, close: number[]): SectorStock => ({ code, name: code, marketCap: 1e12, tradable: true, sector: "반도체", industry: "반도체와반도체장비", price: close.at(-1)!, returns: calculateReturns(close.map(close => ({ close }))) });
    const summary = summarizeSectors([stock("005930", [100, 110]), stock("000660", [100, 100]), stock("000990", [100])]);
    expect(summary.find(s => s.sector === "반도체")).toMatchObject({ count: 3, coverage: { "1d": 2, "1w": 0 }, returns: { "1w": null } });
    expect(summary.find(s => s.sector === "반도체")!.returns["1d"]).toBeCloseTo(5);
    expect(summary.find(s => s.sector === "자동차")!.returns["1d"]).toBeNull();
    expect(summary.reduce((sum, s) => sum + s.count, 0)).toBe(3);
  });
  it("선택한 날짜의 시총으로 가중하고 수익률이나 시총이 없으면 제외한다", () => {
    const stock = (code: string, bars: number[]): SectorStock => ({ code, name: code, marketCap: 999, tradable: true, sector: "반도체", industry: null, price: bars.at(-1)!, returns: calculateReturns(bars.map(close => ({ close }))) });
    const rows = [stock("a", [100, 110]), stock("b", [100, 90]), stock("c", [100, 120]), stock("d", [100])];
    const summary = summarizeSectors(rows, "marketCap", { a: 300, b: 100, d: 1000 }).find(s => s.sector === "반도체")!;
    expect(summary.returns["1d"]).toBeCloseTo(5);
    expect(summary.coverage["1d"]).toBe(2);
    expect(summarizeSectors(rows, "marketCap", {}).find(s => s.sector === "반도체")!.returns["1d"]).toBeNull();
    expect(summarizeSectors(rows, "equal").find(s => s.sector === "반도체")!.returns["1d"]).toBeCloseTo(20 / 3);
  });
  it("장비·메모리·소재와 테마별 예외를 구분하고 모르는 업종은 미분류로 보존한다", () => {
    expect(classifySector("042700", "반도체와반도체장비")).toBe("반도체장비");
    expect(classifySector("232140", "반도체와반도체장비")).toBe("반도체장비");
    for (const code of ["005930", "080220", "131970", "005290"]) expect(classifySector(code, "반도체와반도체장비")).toBe("반도체");
    expect(classifySector("298380", "생물공학")).toBe("제약/바이오");
    expect(classifySector("140860", "전자장비와기기")).toBe("IT/전자/디스플레이");
    expect(classifySector("058610", "전기제품")).toBe("조선/방산/기계/원전");
    expect(classifySector("043260", "전기제품")).toBe("IT/전자/디스플레이");
    expect(classifySector("373220", "전기제품")).toBe("2차전지");
    expect(classifySector("034020", "기계")).toBe("조선/방산/기계/원전");
    expect(classifySector("214150", "생물공학")).toBe("화장품/미용/유통");
    expect(classifySector("123450", null)).toBe("기타/미분류");
  });
});
