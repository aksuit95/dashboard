import { completeSum, ratio } from "@/lib/financials/analyze";
import { shiftUp, type Basis, type FlowKey, type Scope, type StatementFlow, type ValuePublication, type ValueReport } from "./model";

type Input = { report: ValueReport; statement: StatementFlow; comparative?: true };
type WeightedInput = Input & { sign: 1 | -1 };
const subtract = (current: number | null, previous: number | null) => completeSum(current, previous == null ? null : -previous);
function grossCapex(ppe: number | null, intangible: number | null) {
  const total = completeSum(ppe, intangible);
  return total != null && total >= 0 ? total : null;
}
function upperMultiple(value: number | null, divisor: number | null) {
  if (value == null || divisor == null || divisor <= 0 || !Number.isSafeInteger(value) || !Number.isSafeInteger(divisor)) return null;
  const dividend = BigInt(value) * BigInt(100);
  const denominator = BigInt(divisor);
  const roundUp = dividend % denominator > BigInt(0) ? BigInt(1) : BigInt(0);
  return Number(dividend / denominator + roundUp) / 100;
}
const endDate = (year: number, quarter: number) => `${year}-${["03-31", "06-30", "09-30", "12-31"][quarter - 1]}`;
const period = (r: ValueReport) => `${r.year}년 ${r.quarter}분기`;

function currentInput(report: ValueReport): Input {
  return { report, statement: report.current };
}

function priorInput(report: ValueReport): Input | null {
  return report.prior && { report, statement: report.prior, comparative: true };
}

function measure(inputs: WeightedInput[], read: (statement: StatementFlow) => number | null) {
  return inputs.length ? completeSum(...inputs.map(({ statement, sign }) => {
    const value = read(statement);
    return value == null ? null : value * sign;
  })) : null;
}

function adjustedCfo(statement: StatementFlow) {
  const { cfo, interestReceived, dividendReceived } = statement.flows;
  return subtract(cfo, completeSum(interestReceived, dividendReceived));
}

function windowInputs(report: ValueReport, reports: ValueReport[]): WeightedInput[] {
  const current = { ...currentInput(report), sign: 1 } as const;
  if (report.quarter === 4) return [current];
  const full = reports.find(r => r.year === report.year - 1 && r.quarter === 4);
  const previous = reports.find(r => r.year === report.year - 1 && r.quarter === report.quarter);
  const prior = priorInput(report) ?? (previous && currentInput(previous));
  return full && prior ? [{ ...currentInput(full), sign: 1 }, current, { ...prior, sign: -1 }] : [];
}

function quarterRows(reports: ValueReport[], end: ValueReport) {
  const last = end.year * 4 + end.quarter;
  return Array.from({ length: 8 }, (_, i) => {
    const index = last - 7 + i;
    const year = Math.floor((index - 1) / 4), quarter = (index - 1) % 4 + 1;
    const report = reports.find(r => r.year === year && r.quarter === quarter);
    const previous = reports.find(r => (quarter === 1 ? r.year === year - 1 && r.quarter === 4 : r.year === year && r.quarter === quarter - 1));
    const comparison = !previous && quarter > 1 ? reports.find(r => r.year === year + 1 && r.quarter === quarter - 1 && r.prior) : undefined;
    const before = previous?.current ?? comparison?.prior;
    const current = report?.current;
    const q = (key: FlowKey) => current ? (quarter === 1 ? current.flows[key] : subtract(current.flows[key], before?.flows[key] ?? null)) : null;
    const cfo = q("cfo"), profit = q("profit"), ppe = q("ppe"), intangible = q("intangible"), capex = grossCapex(ppe, intangible);
    const opening = (quarter === 1 ? current?.openingCash : before?.closingCash) ?? null;
    const closing = current?.closingCash ?? null;
    const investing = q("investing"), financing = q("financing"), fx = q("fx");
    const cashChange = subtract(closing, opening);
    const heldForSaleCash = current && (current.heldForSaleCash != null || before?.heldForSaleCash != null)
      ? (current.heldForSaleCash ?? 0) - (quarter === 1 ? 0 : before?.heldForSaleCash ?? 0) : null;
    const residual = subtract(cashChange, completeSum(cfo, investing, financing, fx, heldForSaleCash ?? 0));
    const precedingCashMismatch = quarter === 1 && current?.openingCash != null && before?.closingCash != null && current.openingCash !== before.closingCash;
    const annualOpeningMismatch = quarter > 1 && current?.openingCash != null && before?.openingCash != null && current.openingCash !== before.openingCash;
    const nonOperating = subtract(q("pretaxProfit"), q("operatingProfit"));
    return {
      year, quarter, end: endDate(year, quarter), report: report ?? null, previous: previous ?? comparison ?? null,
      comparison: Boolean(comparison), cfo, profit, operatingProfit: q("operatingProfit"), nonOperating,
      ppe, intangible, capex, fcf: subtract(cfo, capex),
      adjustedCfo: subtract(cfo, completeSum(q("interestReceived"), q("dividendReceived"))),
      interestReceived: q("interestReceived"), dividendReceived: q("dividendReceived"), buybacks: q("buybacks"),
      investing, financing, fx, heldForSaleCash, opening, closing, cashChange, residual,
      financialPurchases: q("financialPurchases"), financialDisposals: q("financialDisposals"),
      acquisitions: q("acquisitions"), leasePaid: q("leasePaid"),
      signsDiffer: cfo != null && profit != null && cfo * profit < 0,
      openingMismatch: precedingCashMismatch || annualOpeningMismatch,
    };
  });
}

export function analyzeValue(publication: ValuePublication, scope: Scope, basis: Basis, marketDate: string) {
  const reports = publication.reports.filter(r => r.scope === scope);
  const latest = [...reports].sort((a, b) => b.end.localeCompare(a.end))[0];
  const report = basis === "annual" ? reports.filter(r => r.quarter === 4).sort((a, b) => b.end.localeCompare(a.end))[0] : latest;
  if (!report || !latest) return null;
  const inputs = windowInputs(report, reports);
  const value = (key: FlowKey) => measure(inputs, s => s.flows[key]);
  const cfo = value("cfo"), profit = value("profit"), ownerProfit = value("ownerProfit");
  const yearEnd = inputs.length === 3 ? inputs[0].statement.flows : null;
  const priorYtd = inputs.length === 3 ? inputs[2].statement.flows : null;
  const fullYearCapex = yearEnd && grossCapex(yearEnd.ppe, yearEnd.intangible);
  const priorYtdCapex = priorYtd && grossCapex(priorYtd.ppe, priorYtd.intangible);
  const capexMismatch = fullYearCapex != null && priorYtdCapex != null && fullYearCapex < priorYtdCapex;
  const capex = capexMismatch ? null : grossCapex(value("ppe"), value("intangible"));
  const fcf = subtract(cfo, capex);
  const interestDividendAdjusted = measure(inputs, adjustedCfo);
  const start = endDate(report.year - 1, report.quarter);
  const previousReport = reports.find(r => r.end === start);
  const priorStatement = inputs.length === 3 ? inputs[2].statement : null;
  const previousStatement = previousReport?.current;
  const samePrior = priorStatement?.flows.profit != null && priorStatement.flows.cfo != null &&
    priorStatement.flows.profit === previousStatement?.flows.profit && priorStatement.flows.cfo === previousStatement.flows.cfo;
  const verifiedPrior = samePrior ? previousStatement?.adjustments : null;
  const adjustment = (key: "depreciation" | "other" | "workingCapital") => measure(inputs, statement =>
    (statement.adjustments ?? (statement === priorStatement ? verifiedPrior : null))?.[key] ?? null);
  const depreciation = adjustment("depreciation"), other = adjustment("other"), workingCapital = adjustment("workingCapital");
  const ownerEarnings = subtract(completeSum(profit, depreciation, other, workingCapital), capex);
  const cashProducts = completeSum(report.cash, report.shortProducts, report.longProducts);
  const cashProductsMinimum = report.cash == null ? null : report.cash + (report.shortProducts ?? 0) + (report.longProducts ?? 0);
  const debt = completeSum(report.loansAndBonds, report.leases);
  const market = publication.market?.date === marketDate ? publication.market : null;
  const rate = publication.rate?.date === marketDate ? publication.rate : null;
  const fcfYield = ratio(fcf, market?.marketCap ?? null, 100);
  const ev = subtract(completeSum(market?.marketCap ?? null, debt), cashProducts);
  const debtMaximum = report.financingDebtMaximum!=null && report.financingDebtMaximum >=
    (report.loansAndBonds??0)+(report.leases??0) ? report.financingDebtMaximum : null;
  const evCeiling = ev==null ? subtract(completeSum(market?.marketCap ?? null, debt ?? debtMaximum), cashProducts ?? cashProductsMinimum) : null;
  const payout = (key: "dividends" | "buybacks") => {
    // A verified zero full-year gross cash payment also bounds its year-to-date subset at zero.
    const fullYear = inputs.length === 3 ? inputs[0].statement.flows[key] : null;
    return measure(inputs, statement => {
      if (statement.flows[key] != null) return statement.flows[key];
      if (inputs.length !== 3 || statement !== inputs[2].statement) return null;
      return fullYear === 0 ? 0 : samePrior ? previousStatement?.flows[key] ?? null : null;
    });
  };
  const dividends = payout("dividends");
  const amountRetained = subtract(ownerProfit, dividends);
  const startQuote = publication.periodQuotes[start], endQuote = publication.periodQuotes[report.end];
  const marketCapChange = subtract(endQuote?.marketCap ?? null, startQuote?.marketCap ?? null);
  const buybacks = payout("buybacks");
  const shareholderReturn = completeSum(dividends, buybacks);
  const retentionTest = ratio(completeSum(marketCapChange, shareholderReturn), amountRetained);
  const previousProfit = report.quarter === 4 && report.prior ? report.prior.flows.ownerProfit :
    previousReport ? measure(windowInputs(previousReport, reports), s => s.flows.ownerProfit) : null;
  const incrementalRoe = ratio(subtract(ownerProfit, previousProfit), amountRetained, 100);
  const trend = quarterRows(reports, latest);
  const selectedQuarter = report.end === latest.end ? trend.at(-1)! : quarterRows(reports, report).at(-1)!;
  const periodSignsDiffer = cfo != null && profit != null && cfo * profit < 0;
  const warnings: string[] = [];
  if (inputs.length === 0) warnings.push("같은 범위의 TTM 공시가 부족합니다.");
  if (inputs.some(input => input.comparative)) warnings.push(`${period(report)} 공시의 전년 동기 비교 열을 사용했습니다.${
    publication.code === shiftUp.code && scope === "CFS" && start < "2025-12-31" ? " 시프트업은 2025년 4분기에 연결재무제표를 처음 작성했습니다." : ""
  }`);
  if (periodSignsDiffer) warnings.push((basis === "annual" ? "연간" : "TTM") + " 순이익과 영업현금흐름 부호가 다릅니다.");
  if (selectedQuarter.openingMismatch) warnings.push("현금흐름표의 기초 현금이 비교 공시와 다릅니다.");
  if (selectedQuarter.residual != null && selectedQuarter.residual !== 0) warnings.push("현금 증감과 활동별 현금흐름 합계에 차이가 있습니다.");
  if (ownerEarnings != null && profit != null && ownerEarnings < profit) warnings.push("추정 오너 이익이 같은 기간 순이익보다 낮습니다.");
  const exactCashRatio = ratio(cashProducts, market?.marketCap ?? null, 100);
  const minimumCashRatio = ratio(cashProductsMinimum, market?.marketCap ?? null, 100);
  return { report, inputs, market, rate, cfo, profit, ownerProfit, operatingProfit: value("operatingProfit"), pretaxProfit: value("pretaxProfit"),
    capex, capexMismatch, fcf, fcfYield, cashConversion: ratio(cfo, profit, 100),
    interestDividendAdjusted, ownerEarnings, depreciation, other, workingCapital, retentionTest, amountRetained,
    dividends, buybacks, shareholderReturn, start, startQuote, endQuote, marketCapChange, previousProfit, incrementalRoe, cashProducts, cashProductsMinimum,
    cashRatio: exactCashRatio ?? (minimumCashRatio == null ? null : Math.floor(minimumCashRatio * 100) / 100),
    cashRatioIsMinimum: exactCashRatio == null && minimumCashRatio != null, debt, ev, evMultiple: ratio(ev, cfo),
    evMultipleMaximum: upperMultiple(evCeiling, cfo),
    trend, selectedQuarter, periodSignsDiffer, warnings };
}
