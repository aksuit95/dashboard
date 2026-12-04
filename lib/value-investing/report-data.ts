import type { StatementFlow, ValueReport } from "./model";

const balanceFields = ["cash", "shortProducts", "longProducts", "loansAndBonds", "leases"] as const;

function supplementFlow(report: StatementFlow, evidence: StatementFlow): StatementFlow | null {
  const complete = { ...report.flows };
  for (const key of ["cfo", "profit"] as const) {
    if (complete[key] != null && evidence.flows[key] != null && complete[key] !== evidence.flows[key]) return null;
  }
  for (const key of Object.keys(complete) as (keyof typeof complete)[]) complete[key] ??= evidence.flows[key];
  return { ...report, flows: complete, openingCash: report.openingCash ?? evidence.openingCash,
    closingCash: report.closingCash ?? evidence.closingCash, adjustments: report.adjustments ?? evidence.adjustments,
    ...(report.heldForSaleCash == null && evidence.heldForSaleCash != null && { heldForSaleCash: evidence.heldForSaleCash }) };
}

export function supplementSameValueFiling(report: ValueReport, evidence: ValueReport): ValueReport {
  if (report.receipt !== evidence.receipt || report.scope !== evidence.scope || report.end !== evidence.end) return report;
  const current = supplementFlow(report.current, evidence.current);
  if (!current) return report;
  const prior = report.prior && evidence.prior ? supplementFlow(report.prior, evidence.prior) ?? report.prior : report.prior ?? evidence.prior;
  const result = { ...report, current, prior };
  for (const key of balanceFields) result[key] ??= evidence[key];
  if(evidence.financingDebtMaximum!=null)result.financingDebtMaximum ??= evidence.financingDebtMaximum;
  return result;
}
