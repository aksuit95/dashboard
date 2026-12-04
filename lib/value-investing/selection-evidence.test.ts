import { describe, expect, it } from "vitest";
import { analyzeValue } from "./analyze";
import { flowLabels, type Flows, type ValuePublication, type ValueReport } from "./model";
import { selectionEvidence } from "./selection-evidence";

describe("선별 종목 공시 근거", () => {
  it("같은 현금전환율에도 종목의 실제 조정 항목과 해당 공시를 표시한다", () => {
    const date = "2026-12-03";
    const flows = { ...Object.fromEntries(Object.keys(flowLabels).map(key => [key, null])),
      cfo: 5e11, profit: 2.5e11 } as Flows;
    function evidence(label: string, won: number, receipt: string) {
      const report: ValueReport = {
        year: 2025, quarter: 4, end: "2025-12-31", scope: "CFS", receipt, filedAt: "2026-03-18", fetchedAt: date,
        current: { flows, openingCash: null, closingCash: null,
          adjustments: { depreciation: 0, other: 0, workingCapital: 0, rows: [{ label, won }] } },
        prior: null, cash: null, shortProducts: null, longProducts: null, loansAndBonds: null, leases: null, audit: [],
      };
      const data: ValuePublication = { version: 1, code: "111111", publishedAt: date, marketDate: date,
        reports: [report], rate: null, market: null, periodQuotes: {}, warnings: [] };
      const analysis = analyzeValue(data, "CFS", "ttm", date)!;
      expect(analysis.cashConversion).toBe(200);
      return selectionEvidence(data, analysis, date).cashConversion;
    }

    expect(evidence("사용권자산감가상각비 조정", 247_100_000_000, "20260318001672")).toEqual({
      text: expect.stringContaining("사용권자산감가상각비 2,471억원"),
      filings: [{ receipt: "20260318001672", end: "2025-12-31" }],
    });
    expect(evidence("파생상품평가손실 조정", 31_600_000_000, "20260318001673")).toEqual({
      text: expect.stringContaining("파생상품평가손실 316억원"),
      filings: [{ receipt: "20260318001673", end: "2025-12-31" }],
    });
  });

  it("증분 ROE의 순이익 증가를 설명할 때 영업이익과 영업외손익을 비교한다", () => {
    const date = "2026-12-03";
    const reports: ValueReport[] = [2025, 2024].map((year, i) => ({
      year, quarter: 4, end: `${year}-12-31`, scope: "OFS", receipt: i ? "20250318001672" : "20260318001672",
      filedAt: `${year + 1}-03-18`, fetchedAt: date,
      current: { flows: { ...Object.fromEntries(Object.keys(flowLabels).map(key => [key, null])),
        ownerProfit: i ? 4e10 : 12e10, operatingProfit: 5e10, pretaxProfit: i ? 4e10 : 13e10, dividends: 0 } as Flows,
        adjustments: null, openingCash: null, closingCash: null },
      prior: null, cash: null, shortProducts: null, longProducts: null, loansAndBonds: null, leases: null, audit: [],
    }));
    const data: ValuePublication = { version: 1, code: "111111", publishedAt: date, marketDate: date,
      reports, rate: null, market: null, periodQuotes: {}, warnings: [] };
    const value = selectionEvidence(data, analyzeValue(data, "OFS", "ttm", date)!, date).incrementalRoe;
    expect(value?.text).toContain("100억원 손실에서 800억원 이익으로 돌아서 별도 순이익이 800억원 늘었어요");
    expect(value?.filings.map(filing => filing.receipt)).toEqual(["20260318001672", "20250318001672"]);
  });
});
