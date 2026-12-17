import { readFile } from "node:fs/promises";
import { deploymentRead } from "@/lib/deployment-read";
import { publishedFinancials } from "@/lib/financials/source";
import { publishedValueBoard } from "@/lib/value-investing/board";

// Keep every validated filing. The request-time date and observation checks in
// financialSignals must still decide which filings were available on the day.
export async function buildSignalInputs() {
  const financials = await Promise.all((["kospi200", "kosdaq150"] as const).map(async universe => {
    const board = await publishedFinancials(universe);
    return board && { companies: board.companies.map(({ code, reports }) => ({
      code,
      reports: reports.map(({ filedAt, fetchedAt, periodEnd, year, quarter, scope, receipt, values }) => ({
        filedAt, fetchedAt, periodEnd, year, quarter, scope, receipt, values: { operatingProfit: values.operatingProfit },
      })),
    })) };
  }));
  const values = await Promise.all(([undefined, "kospi200", "kosdaq150"] as const).map(async universe => {
    const board = await publishedValueBoard(universe);
    return board && { stocks: board.stocks.map(({ company, data }) => ({
      company: { code: company.code },
      data: { reports: data.reports.map(({ filedAt, fetchedAt, end, scope, receipt, current, prior }) => ({
        filedAt, fetchedAt, end, scope, receipt,
        current: { flows: { cfo: current.flows.cfo } },
        prior: prior && { flows: { cfo: prior.flows.cfo } },
      })) },
    })) };
  }));
  return { financials, values };
}

export const readSignalInputs = deploymentRead(async (): ReturnType<typeof buildSignalInputs> => {
  if (process.env.VERCEL !== "1" || process.env.NODE_ENV !== "production") return buildSignalInputs();
  return JSON.parse(await readFile(".dashboard-build/signal-inputs.json", "utf8"));
});
