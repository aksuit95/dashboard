import { describe, expect, it } from "vitest";
import { flowLabels, type Flows, type ValueBoard, type ValuePublication, type ValueReport } from "./model";
import { buildValueScreen, compareScreenRows, filterScreenRows, passesValueScreen, screenOptions, selectionStrength, valueHref } from "./screen";

const date = "2026-12-01";
const now = "2026-12-02T04:00:00Z";
const initial = { ...Object.fromEntries(Object.keys(flowLabels).map(key => [key, null])),
  cfo: 100, ppe: 10, intangible: 5, profit: 50 } as Flows;

function report(year: number): ValueReport {
  return { year, quarter: 4, end: year + "-12-31", scope: "CFS", receipt: "20260318001672",
    filedAt: "2026-03-18", fetchedAt: now, current: { flows: initial, openingCash: null, closingCash: null, adjustments: null },
    prior: null, cash: null, shortProducts: null, longProducts: null, loansAndBonds: null, leases: null, audit: [] };
}
function value(code: string, year: number): ValuePublication {
  return { version: 1, code, publishedAt: now, reports: [report(year)], marketDate: date, periodQuotes: {}, rate: null, warnings: [],
    market: { date, priceTime: "15:30 KST", exchange: "KRX", source: "KRX_OPEN_API", close: 10, shares: 100, marketCap: 1000, fetchedAt: now } };
}
const board: ValueBoard = { version: 1, publishedAt: now, marketDate: date, rate: null, stocks: [
  { company: { code: "462870", name: "시프트업", market: "KOSPI", sector: "게임", listedOn: "2024-07-11" }, data: value("462870", 2025) },
  { company: { code: "035420", name: "NAVER", market: "KOSPI", sector: "인터넷", listedOn: "2002-10-29" }, data: value("035420", 2024) },
] };

describe("가치투자 스크리너", () => {
  it("같은 재무 범위·결산일을 비교하고 기준일이 다른 종가를 마스킹한다", () => {
    const options = screenOptions({ scope: "CFS", basis: "annual" });
    const fresh = buildValueScreen(board, options, date);
    expect(fresh.period).toBe("2025-12-31");
    expect(fresh.rows.map(row => row.metrics.fcf)).toEqual([85, null]);
    expect(fresh.rows[1].issues).toContain("비교 기준일의 재무제표 없음");
    const stale = buildValueScreen(board, options, "2026-12-02");
    expect(stale.rows[0].metrics).toMatchObject({ close: null, fcf: 85, fcfYield: null, evMultiple: null });
    expect(buildValueScreen(board, { ...options, scope: "OFS" }, date).rows.every(row => row.metrics.fcf == null)).toBe(true);
  });

  it("업종·이름·코드를 필터링하고 정렬 방향에 관계없이 결측을 마지막에 둔다", () => {
    const { rows } = buildValueScreen(board, screenOptions({ basis: "annual" }), date);
    expect(filterScreenRows(rows, "인터넷", " naver ")).toEqual([rows[1]]);
    expect(filterScreenRows(rows, "게임", "462870")).toEqual([rows[0]]);
    expect(filterScreenRows(rows, "게임", "naver")).toEqual([]);
    expect(compareScreenRows(rows[1], rows[0], "fcf", true)).toBeGreaterThan(0);
    expect(compareScreenRows(rows[1], rows[0], "fcf", false)).toBeGreaterThan(0);
  });

  it("IT서비스 업종을 선택하고 공백 없이 입력한 회사 약칭으로 검색한다", () => {
    const [row] = buildValueScreen(board, screenOptions({ basis: "annual" }), date).rows;
    const company = { ...row, code: "064400", name: "LG씨엔에스", sector: "IT서비스" };
    const options = screenOptions({ sector: "IT서비스" });
    expect(options.sector).toBe("IT서비스");
    expect(filterScreenRows([company], options.sector, "lgcns")).toEqual([company]);
  });

  it("연간 화면은 연간 부호를 비교하고 4분기 단독 부호는 상세에서 확인한다", () => {
    const [first, second] = board.stocks;
    const fullYear = first.data.reports[0];
    const nineMonths = { ...fullYear, quarter: 3 as const, end: "2025-09-30",
      current: { ...fullYear.current, flows: { ...initial, cfo: 40, profit: 75 } } };
    const annualLoss = { ...fullYear, current: { ...fullYear.current, flows: { ...initial, profit: -5 } } };
    const options = screenOptions({ basis: "annual" });
    const screenWithReports = (reports: ValueReport[]) => buildValueScreen({ ...board,
      stocks: [{ ...first, data: { ...first.data, reports } }, second] }, options, date).rows[0];
    expect(screenWithReports([fullYear, nineMonths]).issues).not.toContain("순손실 · 영업현금 유입");
    expect(screenWithReports([annualLoss, nineMonths]).issues).toContain("순손실 · 영업현금 유입");
  });

  it("목록에서 상세로 선택한 비교 기준을 전달한다", () => {
    const options = screenOptions({ scope: "OFS", basis: "ttm", sector: "게임", view: "selected" });
    const url = new URL(valueHref(options, "462870"), "http://localhost");
    expect(url.pathname).toBe("/value-investing/462870");
    expect(Object.fromEntries(url.searchParams)).toEqual(options);
  });

  it.each(["kospi200", "kosdaq150"] as const)("%s 구성은 유지하고 비교 대상이 아닌 금융업에도 시세를 표시한다", universe => {
    const options = screenOptions({ universe, sector: "은행", scope: "CFS", basis: "annual" });
    const [first, second] = board.stocks;
    const financial = { ...first, company: { ...first.company, sector: "은행", valuationExcluded: "금융업" as const } };
    const { rows, period } = buildValueScreen({ ...board, stocks: [financial, second] }, options, date);
    expect(period).toBe("2024-12-31");
    expect(rows[0].metrics).toMatchObject({ close: 10, fcf: null });
    expect(rows[0].issues).toContain("금융업 · 가치투자 비교 산식 제외");
    expect(filterScreenRows(rows, "은행", "")).toEqual([rows[0]]);
    expect(new URL(valueHref(options, first.company.code), "http://localhost").searchParams.get("universe")).toBe(universe);
  });

  it("같은 기준일 금리와 재무 지표로 여섯 조건을 모두 충족한 종목을 선별한다", () => {
    const [row] = buildValueScreen(board, screenOptions({ basis: "ttm" }), date).rows;
    const passing = { ...row, metrics: { ...row.metrics, fcf: 1, fcfYield: 3.86, cashConversion: 90,
      interestDividendAdjusted: 1, retentionTest: 1, incrementalRoe: 3.86 } };
    expect(passesValueScreen(passing, 3.86)).toBe(true);
    expect(passesValueScreen(passing, null)).toBe(false);
    expect(passesValueScreen(passing, 3.87)).toBe(false);
    const excluded = { fcf: 0, fcfYield: null, cashConversion: 89.99, interestDividendAdjusted: 0, retentionTest: 0.99, incrementalRoe: null };
    for (const [key, value] of Object.entries(excluded)) {
      expect(passesValueScreen({ ...passing, metrics: { ...passing.metrics, [key]: value } }, 3.86)).toBe(false);
    }
  });

  it("종목마다 비교군에서 가장 앞서는 지표를 고르고 단독 선별 종목은 기준 대비 여유를 쓴다", () => {
    const [base] = buildValueScreen(board, screenOptions({ basis: "annual" }), date).rows;
    const cash = { ...base, code: "000001", metrics: { ...base.metrics, fcfYield: 5, cashConversion: 190, retentionTest: 1.1, incrementalRoe: 12 } };
    const reinvestment = { ...base, code: "000002", metrics: { ...cash.metrics, cashConversion: 145, incrementalRoe: 40 } };
    const peers = [cash, reinvestment];
    expect(selectionStrength(cash, peers, 4)).toMatchObject({ key: "cashConversion", value: 190 });
    expect(selectionStrength(reinvestment, peers, 4)).toMatchObject({ key: "incrementalRoe", value: 40 });
    expect(selectionStrength(cash, [cash], 4)).toMatchObject({ key: "incrementalRoe", value: 12 });
  });
});
