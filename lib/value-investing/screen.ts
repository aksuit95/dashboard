import { valueCompanyAliases, valueSectors, type ValueUniverse } from "@/config/value-investing";
import { isMinerviniUniverse } from "@/config/minervini";
import { analyzeValue } from "./analyze";
import { selectionEvidence, type StrengthEvidence, type StrengthMetric } from "./selection-evidence";
import { type Basis, type Scope, type ValueBoard, type ValueCompany } from "./model";

export type ScreenParams = { scope?: string; basis?: string; sector?: string; view?: string; universe?: string };
export type ScreenOptions = { scope: Scope; basis: Basis; sector: string; view?: "selected"; universe?: ValueUniverse };
export function screenOptions(params: ScreenParams): ScreenOptions {
  const universe = typeof params.universe === "string" && isMinerviniUniverse(params.universe) ? params.universe : undefined;
  return { scope: params.scope === "OFS" ? "OFS" : "CFS", basis: params.basis === "annual" ? "annual" : "ttm",
    sector: universe && typeof params.sector === "string" ? params.sector.slice(0, 60) : valueSectors.find(sector => sector === params.sector) ?? "",
    ...(universe && { universe }),
    ...(params.view === "selected" && { view: "selected" }) };
}

export function valueHref(options: ScreenOptions, code?: string) {
  const query = new URLSearchParams({ scope: options.scope, basis: options.basis });
  if (options.sector) query.set("sector", options.sector);
  if (options.view) query.set("view", options.view);
  if (options.universe) query.set("universe", options.universe);
  return "/value-investing" + (code ? "/" + code : "") + "?" + query;
}

export const screenMetrics = [
  { key: "close", label: "종가", unit: "won" },
  { key: "fcf", label: "FCF", unit: "eok" },
  { key: "fcfYield", label: "FCF 수익률", unit: "pct" },
  { key: "cashConversion", label: "현금전환율", unit: "pct" },
  { key: "interestDividendAdjusted", label: "이자·배당 제외 영업CF", unit: "eok" },
  { key: "ownerEarnings", label: "오너 이익 추정", unit: "eok" },
  { key: "retentionTest", label: "유보이익 테스트", unit: "multiple" },
  { key: "incrementalRoe", label: "증분 ROE", unit: "pct" },
  { key: "cashRatio", label: "현금·금융자산 비중", unit: "pct" },
  { key: "evMultiple", label: "참고 EV / 영업CF", unit: "multiple" },
] as const;
export type ScreenMetric = (typeof screenMetrics)[number]["key"];
export type ScreenRow = ValueCompany & {
  reportDate: string | null;
  issues: string[];
  cashRatioIsMinimum: boolean;
  evMultipleMaximum?: number | null;
  evDebtStatus?: string;
  strengthEvidence?: Partial<Record<StrengthMetric, StrengthEvidence>>;
  metrics: Record<ScreenMetric, number | null>;
  excludedMetrics?: Partial<Record<ScreenMetric, string>>;
};

export const minimumCashConversion = 90;
export const minimumRetentionTest = 1;

export function passesValueScreen({ metrics }: ScreenRow, ratePercent: number | null) {
  const checks = [
    { value: metrics.fcf, minimum: 0, strict: true },
    { value: metrics.fcfYield, minimum: ratePercent },
    { value: metrics.cashConversion, minimum: minimumCashConversion },
    { value: metrics.interestDividendAdjusted, minimum: 0, strict: true },
    { value: metrics.retentionTest, minimum: minimumRetentionTest },
    { value: metrics.incrementalRoe, minimum: ratePercent },
  ];
  return checks.every(({ value, minimum, strict }) => value != null && minimum != null &&
    Number.isFinite(value) && Number.isFinite(minimum) && (strict ? value > minimum : value >= minimum));
}

export function selectionStrength(row: ScreenRow, peers: readonly ScreenRow[], ratePercent: number) {
  const criteria = [
    ["fcfYield", ratePercent],
    ["cashConversion", minimumCashConversion],
    ["retentionTest", minimumRetentionTest],
    ["incrementalRoe", ratePercent],
  ] as const;
  const strengths = criteria.flatMap(([key, minimum]) => {
    const value = row.metrics[key];
    if (value == null || !Number.isFinite(value) || value <= 0) return [];
    const values = peers.map(peer => peer.metrics[key]).filter((other): other is number => other != null && Number.isFinite(other))
      .sort((a, b) => a - b);
    const middle = Math.floor(values.length / 2);
    const reference = values.length > 1 ? (values[middle] + values[Math.floor((values.length - 1) / 2)]) / 2 : minimum;
    return [{ key, value, ahead: values.filter(other => other < value).length, margin: (value - reference) / (Math.abs(reference) || 1) }];
  });
  return strengths.sort((a, b) => b.ahead - a.ahead || b.margin - a.margin)[0];
}

export function buildValueScreen(board: ValueBoard, options: ScreenOptions, marketDate: string | null) {
  const analyzed = board.stocks.map(({ company, data }) => ({ company, data,
    analysis: company.valuationExcluded ? null : analyzeValue(data, options.scope, options.basis, marketDate ?? "") }));
  const period = analyzed.map(({ analysis }) => analysis?.report.end ?? "").sort().at(-1) || null;
  const rate = board.rate?.date === marketDate ? board.rate : null;
  const rows: ScreenRow[] = analyzed.map(({ company, data, analysis }) => {
    const close = data.market?.date === marketDate ? data.market.close : null;
    const reportDate = analysis?.report.end ?? null;
    const samePeriod = analysis && reportDate === period;
    const issues = [];
    if (company.valuationExcluded) issues.push(`${company.valuationExcluded} · 가치투자 비교 산식 제외`);
    else if (!samePeriod) issues.push(reportDate ? "비교 기준일의 재무제표 없음" : "선택한 범위·기간의 재무제표 없음");
    if (close == null) issues.push("기준일의 KRX 15:30 종가 없음");
    if (samePeriod && analysis.fcf == null) issues.push(analysis.capexMismatch ? "연간·분기 취득액 비교 불가" : "FCF 계산 자료 결측");
    if (samePeriod && analysis.periodSignsDiffer) issues.push(analysis.profit! < 0 ? "순손실 · 영업현금 유입" : "순이익 · 영업현금 유출");
    if (samePeriod && (analysis.selectedQuarter.openingMismatch || (analysis.selectedQuarter.residual ?? 0) !== 0)) issues.push("현금 증감 대사 확인 필요");
    if (data.warnings.some(message => message.includes("DART") || message.includes("정규화"))) issues.push("공시 수집 상태 확인 필요");
    const metrics = Object.fromEntries(screenMetrics.map(({ key }) => [key, key === "close" ? close : samePeriod ? analysis[key] : null])) as ScreenRow["metrics"];
    const excludedMetrics: ScreenRow["excludedMetrics"] = {};
    const evDebtStatus = samePeriod ? [...([
      ["차입금·사채", analysis.report.loansAndBonds], ["리스부채", analysis.report.leases],
    ] as const).flatMap(([label, amount]) => amount == null ? [`${label} 미확인`] : amount === 0 ? [`${label} 0원`] : []),
    ...(analysis.debt==null&&analysis.evMultipleMaximum!=null?["공시 재무활동 부채 합계로 상한 계산"]:[])].join(" · ") : "";
    if (samePeriod) {
      if (analysis.profit != null && analysis.profit <= 0) excludedMetrics.cashConversion = "순이익이 0 이하";
      if (analysis.amountRetained != null && analysis.amountRetained <= 0) {
        excludedMetrics.retentionTest = "유보이익이 0 이하";
        excludedMetrics.incrementalRoe = "유보이익이 0 이하";
      }
      if (analysis.cfo != null && analysis.cfo <= 0) excludedMetrics.evMultiple = "영업활동 현금흐름이 0 이하";
    }
    const row = { ...company, reportDate, issues, metrics, excludedMetrics, cashRatioIsMinimum: Boolean(samePeriod && analysis.cashRatioIsMinimum),
      evMultipleMaximum: samePeriod ? analysis.evMultipleMaximum : null, ...(evDebtStatus && {evDebtStatus}) };
    if (options.view === "selected" && samePeriod && marketDate && passesValueScreen(row, rate?.percent ?? null)) {
      return { ...row, strengthEvidence: selectionEvidence(data, analysis, marketDate) };
    }
    return row;
  });
  return { period, rows, rate };
}

export function compareScreenRows(a: ScreenRow, b: ScreenRow, key: ScreenMetric | "name", descending: boolean) {
  const name = a.name.localeCompare(b.name, "ko") || a.code.localeCompare(b.code);
  if (key === "name") return descending ? -name : name;
  const left = a.metrics[key], right = b.metrics[key];
  if (left == null || right == null) return left == null && right == null ? name : left == null ? 1 : -1;
  return (descending ? right - left : left - right) || name;
}

export function filterScreenRows(rows: ScreenRow[], sector: string, search: string) {
  const normalize = (name: string) => name.replace(/\s+/g, "").toLocaleLowerCase("ko");
  const term = normalize(search);
  return rows.filter(row => (!sector || row.sector === sector) && (!term ||
    row.code.includes(term.toUpperCase()) ||
    [row.name, ...(valueCompanyAliases[row.code] ?? [])].some(name => normalize(name).includes(term))));
}
