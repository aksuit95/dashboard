import { describe, expect, it } from "vitest";
import { analyzeValue } from "./analyze";
import { flowLabels, type Flows, type StatementFlow, type ValuePublication, type ValueReport } from "./model";
import { valueMarketDate } from "./source";

function statement(cfo: number, ppe: number | null, profit: number, openingCash = 0): StatementFlow {
  const flows = Object.fromEntries(Object.keys(flowLabels).map(key => [key, null])) as Flows;
  return { flows: { ...flows, cfo, ppe, profit, ownerProfit: profit, intangible: 5, interestReceived: 2,
    dividendReceived: 0, dividends: 0, buybacks: 0, investing: 0, financing: 0, fx: 0 },
    openingCash, closingCash: openingCash + cfo, adjustments: null };
}

function report(end: string, quarter: ValueReport["quarter"], current: StatementFlow, prior: StatementFlow | null = null): ValueReport {
  return { end, year: Number(end.slice(0, 4)), quarter, receipt: "20261113001557", scope: "CFS",
    filedAt: "2026-11-13", fetchedAt: "2026-11-13T08:00:00Z", current, prior,
    cash: current.closingCash, shortProducts: 0, longProducts: 0, loansAndBonds: 0, leases: 0, audit: [] };
}

const annual = report("2025-12-31", 4, statement(100, 15, 80));
const latest = report("2026-09-30", 3, statement(90, 9, 50, 100), statement(75, 11, 60));
const earlier = report("2026-06-30", 2, statement(40, 7, 60, 100));
const marketDate = "2026-12-01";
const saved: ValuePublication = { version: 1, code: "462870", publishedAt: "2026-12-02T04:00:00Z",
  reports: [annual, earlier, latest], marketDate, rate: { date: marketDate, percent: 3.86, fetchedAt: "2026-12-02T04:00:00Z" },
  market: { date: marketDate, source: "KRX_OPEN_API", exchange: "KRX", priceTime: "15:30 KST",
    close: 10, shares: 100, marketCap: 1000, fetchedAt: "2026-12-02T04:00:00Z" }, periodQuotes: {}, warnings: [] };

describe("시프트업 가치투자", () => {
  it("같은 범위 원문 비교 열로 TTM을 만들고 분기 현금 증감을 대조한다", () => {
    const result = analyzeValue(saved, "CFS", "ttm", marketDate)!;
    expect(result).toMatchObject({ cfo: 115, capex: 18, fcf: 97, interestDividendAdjusted: 113,
      periodSignsDiffer: false, selectedQuarter: { cfo: 50, profit: -10, residual: 0, signsDiffer: true } });
    expect(result.warnings.some(warning => warning.includes("부호"))).toBe(false);
    expect(result.fcfYield).toBeCloseTo(9.7);
    expect(result.inputs.at(-1)?.comparative).toBe(true);
    expect(result.trend).toHaveLength(8);
  });

  it("다른 연결 범위와 조회일이 다른 종가를 계산에 사용하지 않는다", () => {
    const data = { ...saved, reports: [{ ...annual, scope: "OFS" as const }, earlier, latest] };
    const result = analyzeValue(data, "CFS", "ttm", "2026-12-02")!;
    expect(result).toMatchObject({ market: null, rate: null, fcf: null, fcfYield: null, incrementalRoe: null });
    expect(result.selectedQuarter.cfo).toBe(50);
  });

  it("미공시 CAPEX를 결측으로 유지한다", () => {
    const partial = { ...saved, reports: [annual, earlier, { ...latest, current: statement(90, null, 50, 100) }] };
    expect(analyzeValue(partial, "CFS", "ttm", marketDate)).toMatchObject({ cfo: 115, capex: null, fcf: null });
  });

  it("연간 총취득액이 전년 누적보다 작으면 TTM FCF를 결측으로 표시한다", () => {
    const inconsistent = { ...saved, reports: [annual, earlier, { ...latest, prior: statement(75, 20, 60) }] };
    expect(analyzeValue(inconsistent, "CFS", "ttm", marketDate)).toMatchObject({ capexMismatch: true, fcf: null });
  });

  it("금융상품 일부만 확인되면 현금 비중의 하한과 EV 배수 상한을 구분한다", () => {
    const data = { ...saved, reports: [{ ...annual, cash: 12345, shortProducts: 1, longProducts: null }],
      market: { ...saved.market!, marketCap: 1_000_000 } };
    expect(analyzeValue(data, "CFS", "annual", marketDate)).toMatchObject({
      cashProducts: null, cashProductsMinimum: 12346, cashRatio: 1.23, cashRatioIsMinimum: true, ev: null,
      evMultiple: null, evMultipleMaximum: 9876.54,
    });
    expect(analyzeValue(data, "CFS", "annual", "2026-12-02")).toMatchObject({ cashRatio: null, cashRatioIsMinimum: false });
    expect(analyzeValue({ ...data, reports: [{ ...data.reports[0], leases: null }] }, "CFS", "annual", marketDate)?.evMultipleMaximum).toBeNull();
  });

  it("전년 연간 자사주 현금 취득액이 0이면 비교 누적 결측을 0으로 판정한다", () => {
    const prior = latest.prior!;
    const data = { ...saved, reports: [annual, { ...latest, prior: { ...prior, flows: { ...prior.flows, buybacks: null } } }] };
    expect(analyzeValue(data, "CFS", "ttm", marketDate)?.shareholderReturn).toBe(0);
  });

  it("uses a reconciled financing liability limit only for an EV multiple upper bound", () => {
    const filing={...annual,cash:100,loansAndBonds:null,leases:0,financingDebtMaximum:30};
    const data={...saved,reports:[filing],market:{...saved.market!,marketCap:1_000}};
    expect(analyzeValue(data,"CFS","annual",marketDate)).toMatchObject({debt:null,ev:null,evMultiple:null,evMultipleMaximum:9.3});
    expect(analyzeValue({...data,reports:[{...filing,leases:40}]},"CFS","annual",marketDate)?.evMultipleMaximum).toBeNull();
  });

  it("매각예정자산으로 분류된 현금을 분기 대사에 반영한다", () => {
    const withReclassification = { ...saved, reports: [annual, earlier, { ...latest,
      current: { ...latest.current, closingCash: 185, heldForSaleCash: -5 } }] };
    expect(analyzeValue(withReclassification, "CFS", "ttm", marketDate)?.selectedQuarter)
      .toMatchObject({ heldForSaleCash: -5, residual: 0 });
  });

  it("장중에는 직전 거래일, 마감 후에는 당일을 요구한다", () => {
    expect(valueMarketDate(new Date("2026-12-02T15:29:59+09:00"))).toBe("2026-12-01");
    expect(valueMarketDate(new Date("2026-12-02T15:30:00+09:00"))).toBe("2026-12-02");
    expect(valueMarketDate(new Date("2026-12-06T16:00:00+09:00"))).toBe("2026-12-04");
  });
});
