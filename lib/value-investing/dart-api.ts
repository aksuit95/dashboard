import { completeSum } from "@/lib/financials/analyze";
import { parseAmount, parseFinancialReport, type DartAccount } from "@/lib/financials/parse";
import type { FinancialReport, Metric } from "@/lib/financials/types";
import { detailedPeerCashAdjustments, intangibleOnlyAmortized, peerCashAdjustments, peerCashOutflows, peerDebtCarryingBalances, peerFinancialProducts, peerFundingBalances, peerFundingNoteBalances, peerIntangibleCashPurchase, peerLeaseBalance, peerLiabilityCategories, peerLoansAndBonds, peerNoteTables, peerOperatingCashRows, peerOperatingReceipts, peerReconciledDebtAmounts, peerSeparateLoanAndBondNotes, peerTaggedDebtNotes, peerZeroFundingBalances, reportsZeroCashDividends } from "./dart";
import { flowLabels, type FlowKey, type Scope, type StatementFlow, type ValueReport } from "./model";

export type ApiAccount = DartAccount & { frmtrm_amount?: string; frmtrm_add_amount?: string; fs_div?: Scope };
type Selector = { statement: "BS" | "CF" | "IS"; ids?: RegExp; names?: string[] };
const baseKeys: Partial<Record<FlowKey, Metric>> = {
  cfo: "ocf", ppe: "ppe", intangible: "intangible", profit: "profit", operatingProfit: "operatingProfit",
  dividends: "dividends", buybacks: "buybacks", investing: "icf", financing: "financing", fx: "fx",
};
const extra: Partial<Record<FlowKey, Selector>> = {
  ownerProfit: { statement: "IS", ids: /^ProfitLossAttributableToOwnersOfParent$/ },
  pretaxProfit: { statement: "IS", ids: /^ProfitLossBeforeTax$/ },
  ppe: { statement: "CF", names: ["유형자산의취득으로인한현금유출", "유형자산취득에따른현금유출", "유형자산취득액"] },
  intangible: { statement: "CF", ids: /^PurchaseOfIntangibleAssetsOtherThanGoodwill$/, names: ["무형자산의취득으로인한현금유출", "무형자산취득에따른현금유출", "무형자산취득액"] },
  interestPaid: { statement: "CF", ids: /^InterestPaidClassifiedAs(?:Operating|Financing)Activities$/ },
  taxPaid: { statement: "CF", ids: /^IncomeTaxesPaidRefundClassifiedAsOperatingActivities$/ },
  dividends: { statement: "CF", ids: /^DividendsPaidToEquityHoldersOfParent.*$/ },
  buybacks: { statement: "CF", ids: /^(?:AcquisitionOfTreasuryShares|PurchaseOfTreasuryShares)$/,
    names: ["자기주식의취득으로인한현금의유출", "자기주식취득으로인한현금유출", "자기주식의취득액", "자사주의취득", "자사주취득"] },
  financialPurchases: { statement: "CF", ids: /^PurchaseOfFinancialAssets(?:Measured)?AtAmortisedCostClassifiedAsInvestingActivities$/ },
  financialDisposals: { statement: "CF", ids: /^ProceedsFromSales(?:OrMaturity)?OfFinancialAssets(?:Measured)?AtAmortisedCostClassifiedAsInvestingActivities$/ },
  acquisitions: { statement: "CF", ids: /^CashFlows(?:UsedInObtaining|FromLosing)ControlOfSubsidiariesOrOtherBusinessesClassifiedAsInvestingActivities$/ },
  leasePaid: { statement: "CF", ids: /^PaymentsOf(?:FinanceLease|Lease)LiabilitiesClassifiedAsFinancingActivities$/ },
};
const outflows = new Set<FlowKey>(["ppe", "intangible", "dividends", "buybacks", "interestPaid", "taxPaid", "leasePaid", "financialPurchases"]);
const idOf = (s: string) => s.replace(/^(ifrs-full|ifrs|dart)_/, "");
const label = (s: string) => s.replace(/[\s·ㆍ]/g, "");
const operatingReceiptId = /^(?:Interest|Dividends)ReceivedClassifiedAsOperatingActivities$/;
const cashAssetParts = {
  ppe: [
    /^(?:PurchaseOfLand|토지의취득)$/, /^(?:PurchaseOfBuildings|건물의취득)$/,
    /^(?:PurchaseOfStructure|구축물의취득)$/, /^(?:PurchaseOfConstructionInProgress|건설중인자산의취득)$/,
    /^(?:PurchaseOfMachinery|기계장치의취득)$/, /^(?:PurchaseOfOfficeEquipment|사무용비품의취득)$/,
    /^(?:PurchaseOfVehicles|차량운반구의취득)$/, /^인테리어의취득$/,
  ],
  intangible: [/^(?:PurchaseOfIntangibleAssetsUnderDevelopment|개발중인무형자산의취득)$/,
    /^(?:PurchaseOfComputerSoftware|컴퓨터소프트웨어의취득)$/, /^(?:PurchaseOfOtherIntangibleAssets|기타무형자산의취득)$/],
} as const;

export function needsOperatingReceiptOriginal(raw: ApiAccount[]) {
  return raw.some(row => row.sj_div === "CF" && operatingReceiptId.test(idOf(row.account_id)) &&
    [row.thstrm_amount, row.frmtrm_amount].some(rawAmount => (parseAmount(rawAmount) ?? 0) < 0));
}

export function normalizeArchivedReport(report: FinancialReport, corpCode: string, now: Date, xml?: string): ValueReport {
  const accounts = report.accounts ?? Object.values(report.evidence).flat().map(item => ({
    id: item.id, name: item.name, statement: item.statement, amount: item.raw, currency: report.currency,
  }));
  const rows = [...new Map(accounts.map(item => [[item.statement, item.id, item.name, item.amount].join("\0"), item])).values()];
  const normalized = normalizeApiReport(rows.map(item => ({
    rcept_no: report.receipt, reprt_code: report.reportCode, bsns_year: String(report.year), corp_code: corpCode,
    fs_div: report.scope, sj_div: item.statement, account_id: item.id, account_nm: item.name, currency: item.currency,
    thstrm_amount: item.amount, thstrm_add_amount: item.amount,
  })), corpCode, report.year, report.quarter, report.scope, now, xml ? { xml, enrichNotes: true } : undefined);
  return { ...normalized, fetchedAt: report.fetchedAt, prior: null, source: "DART_ARCHIVE" };
}

/** Read the structured filing without using a different scope or assigning zero to missing lines. */
export function normalizeApiReport(raw: ApiAccount[], corpCode: string, year: number, quarter: ValueReport["quarter"], scope: Scope, now: Date,
  original?: { xml: string; enrichNotes?: boolean }): ValueReport {
  if (raw.some(row => row.fs_div != null && row.fs_div !== scope)) throw new Error("DART 재무제표 범위 불일치");
  const base = parseFinancialReport(raw, { corpCode, year, quarter, scope, now });
  const notes = original?.enrichNotes ? peerNoteTables(original.xml, scope) : [];
  const originalOperating = original ? peerOperatingCashRows(original.xml, scope, base.periodEnd) : null;
  const originalOutflows = original?.enrichNotes ? peerCashOutflows(original.xml, scope, base.periodEnd) : null;
  const verifiedZeroDividend = original?.enrichNotes ? reportsZeroCashDividends(original.xml) : false;
  const income = (row: ApiAccount) => row.sj_div === "CIS" || row.sj_div === "IS";
  function value(row: ApiAccount, prior: boolean) {
    if (income(row) && quarter !== 4) return parseAmount(prior ? row.frmtrm_add_amount : row.thstrm_add_amount);
    return parseAmount(prior ? row.frmtrm_amount : row.thstrm_amount);
  }
  function unique(rows: ApiAccount[], prior: boolean) {
    const preferred = rows.some(row => row.sj_div === "IS") ? rows.filter(row => row.sj_div === "IS") : rows;
    const values = new Set(preferred.map(row => value(row, prior)));
    return values.size === 1 ? values.values().next().value ?? null : null;
  }
  function canonical(metric: Metric, prior: boolean) {
    const candidates = base.evidence[metric] ?? [];
    return unique(raw.filter(row => candidates.some(e => row.account_id === e.id && row.account_nm === e.name && row.sj_div === e.statement)), prior);
  }
  function pick(selector: Selector, prior = false) {
    return unique(raw.filter(row => (selector.statement === "IS" ? income(row) : row.sj_div === selector.statement) &&
      (selector.ids?.test(idOf(row.account_id)) || selector.names?.includes(label(row.account_nm)))), prior);
  }
  function assetParts(key: keyof typeof cashAssetParts, prior: boolean) {
    const groups = cashAssetParts[key].map(pattern => raw.filter(row => row.sj_div === "CF" &&
      (pattern.test(idOf(row.account_id)) || pattern.test(label(row.account_nm))))).filter(group => group.length > 0);
    return groups.length ? completeSum(...groups.map(group => {
      const reported = unique(group, prior);
      return reported == null ? null : Math.abs(reported);
    })) : null;
  }
  function operatingReceipt(kind: "Interest" | "Dividends", prior: boolean) {
    const id = new RegExp(`^${kind}ReceivedClassifiedAsOperatingActivities$`);
    const rows = raw.filter(row => row.sj_div === "CF" && id.test(idOf(row.account_id)));
    if (rows.length) {
      const operating = unique(rows, prior);
      if (operating == null || operating === 0) return operating;
      const signs = new Set(rows.map(row => originalOperating?.(row.account_nm, operating, prior)).filter((n): n is number => n != null));
      if (signs.size > 1) return null;
      return signs.values().next().value ?? (operating > 0 ? operating : null);
    }
    const other = pick({ statement: "CF", ids: new RegExp(`^${kind}ReceivedClassifiedAs(?:Investing|Financing)Activities$`) }, prior);
    return other == null ? null : 0;
  }
  function flow(prior: boolean): StatementFlow {
    const flows = Object.fromEntries((Object.keys(flowLabels) as FlowKey[]).map(key => {
      const metric = baseKeys[key], selector = extra[key];
      const mapped = metric ? canonical(metric, prior) : null;
      const supplemental = selector ? pick(selector, prior) : null;
      const amount = key === "dividends" ? supplemental ?? mapped : mapped ?? supplemental;
      return [key, amount != null && outflows.has(key) ? Math.abs(amount) : amount];
    })) as StatementFlow["flows"];
    flows.interestReceived = operatingReceipt("Interest", prior);
    flows.dividendReceived = operatingReceipt("Dividends", prior);
    const verifiedOperating = original?.enrichNotes ? peerOperatingReceipts(original.xml, scope, base.periodEnd, prior, flows.cfo) : null;
    flows.interestReceived ??= verifiedOperating?.interestReceived ?? null;
    flows.dividendReceived ??= verifiedOperating?.dividendReceived ?? null;
    // A combined PPE and investment-property line does not identify comparable PPE cash purchases.
    if (!raw.some(row => row.sj_div === "CF" && /^유형자산및투자부동산의취득$/.test(label(row.account_nm)))) {
      flows.ppe ??= assetParts("ppe", prior);
    }
    flows.intangible ??= assetParts("intangible", prior);
    if (flows.intangible == null && original?.enrichNotes) {
      flows.intangible = peerIntangibleCashPurchase(original.xml, scope, base.periodEnd, prior, flows.investing);
    }
    if (flows.intangible == null && intangibleOnlyAmortized(notes, prior, quarter === 4)) flows.intangible = 0;
    if (scope === "OFS") flows.ownerProfit = flows.profit;
    if (flows.dividends == null && verifiedZeroDividend) flows.dividends = 0;
    flows.buybacks ??= originalOutflows?.("buybacks", prior, flows.financing, false) ?? null;
    flows.dividends ??= originalOutflows?.("dividends", prior, flows.financing,
      raw.some(row => row.sj_div === "CF" && /^DividendsPaidClassifiedAsOperatingActivities$/.test(idOf(row.account_id)))) ?? null;
    const generated = pick({ statement: "CF", ids: /^(?:Net)?Cash[Ff]lowsFromUsedInOperations$/,
      names: ["영업으로부터창출된현금흐름", "영업활동으로부터창출된현금흐름", "영업에서창출된현금흐름", "영업에서창출된현금", "영업으로부터창출된현금"] }, prior) ?? verifiedOperating?.generated ?? null;
    const noncash = pick({ statement: "CF", ids: /^AdjustmentsForReconcileProfitLoss$/ }, prior);
    const working = pick({ statement: "CF", ids: /^(?:AdjustmentsForAssetsLiabilitiesOfOperatingActivities|IncreaseDecreaseInWorkingCapital)$/ }, prior);
    const heldForSaleCash = pick({ statement: "CF", names: ["매각예정의일부로분류된현금및현금성자산", "매각예정자산에포함된현금및현금성자산"] }, prior);
    let openingCash = canonical("openingCash", prior);
    const closingCash = canonical("endingCash", prior);
    const previousBalance = canonical("cash", true);
    const swappedChange = completeSum(flows.cfo, flows.investing, flows.financing, openingCash, heldForSaleCash ?? 0);
    // Some interim filings transpose FX and opening cash. Confirm against the independently reported BS and cash bridge.
    if (!prior && openingCash != null && closingCash != null && flows.fx != null && flows.fx === previousBalance &&
      openingCash !== previousBalance && swappedChange != null && closingCash === previousBalance + swappedChange &&
      closingCash === base.values.cash) {
      const fx = openingCash;
      openingCash = previousBalance;
      flows.fx = fx;
    }
    return { flows, openingCash, closingCash, ...(heldForSaleCash == null ? {} : { heldForSaleCash }),
      adjustments: notes.length || original?.enrichNotes ? detailedPeerCashAdjustments(notes, original?.xml, scope, base.periodEnd, prior,
        { profit: flows.profit, pretax: flows.pretaxProfit, generated, noncash, working, cfo: flows.cfo }) ??
        peerCashAdjustments(notes, flows.profit, generated) : null };
  }
  const current = flow(false), previous = flow(true);
  const prior = previous.flows.cfo != null && previous.flows.profit != null ? previous : null;
  const products = peerFinancialProducts(notes);
  const shortProducts = pick({ statement: "BS", ids: /^CurrentFinancialAssetsAtAmortisedCost$/i }) ?? base.values.shortInvestments ??
    pick({ statement: "BS", ids: /^ShorttermDepositsNotClassifiedAsCashEquivalents$/i }) ?? products.short;
  const longProducts = pick({ statement: "BS", ids: /^NoncurrentFinancialAssetsAtAmortisedCost$/i }) ??
    pick({ statement: "BS", ids: /^LongtermDepositsNotClassifiedAsCashEquivalents$/i, names: ["장기금융상품", "장기금융예치금", "장기금융기관예치금"] }) ?? products.long;
  const bs = (names: string[], ids?: RegExp) => pick({ statement: "BS", names, ids });
  const short = bs(["단기차입금"], /^(?:ShorttermBorrowings|CurrentLoansReceived)$/);
  const long = bs(["장기차입금"], /^(?:NoncurrentPortionOfNoncurrentLoansReceived|LongtermBorrowings|LongTermBorrowingsGross)$/);
  const longBonds = bs(["비유동사채"], /^NoncurrentPortionOfNoncurrentBondsIssued$/);
  const currentDue = bs(["유동성사채및장기차입금", "유동성장기차입금및사채", "유동성장기차입금및유동성사채"]) ??
    completeSum(bs(["유동성장기차입금"], /^CurrentPortionOfNoncurrentLoansReceived$/),
      bs(["유동성사채", "유동사채"], /^(?:CurrentBondsIssuedAndCurrentPortionOfNoncurrentBondsIssued|CurrentPortionOfNoncurrentBondsIssued)$/));
  const extraDebt = raw.some(row => row.sj_div === "BS" && /전환사채|교환사채|신주인수권부사채|기업어음|금융리스채무/.test(row.account_nm) &&
    (parseAmount(row.thstrm_amount) ?? 0) !== 0);
  const face = { loans: [] as number[], leases: [] as number[] };
  for (const row of raw.filter(row => row.sj_div === "BS")) {
    const amount = value(row, false);
    if (amount == null || amount < 0) continue;
    if (/^(?:Current|Noncurrent)LeaseLiabilities$/.test(idOf(row.account_id))) face.leases.push(amount);
    else if (/^(?:(?:Current|Noncurrent)?(?:PortionOf)?(?:Noncurrent)?(?:Shortterm|Longterm)?(?:LoansReceived|Borrowings|BondsIssued)\w*|ConvertibleBondsNet)$/i.test(idOf(row.account_id)) ||
      /^(?:(?:단기|장기|유동성|유동|비유동)*(?:차입금|차입부채)(?:\(사채포함\))?|(?:유동성|단기|장기|전환|교환|신주인수권부|전자단기)?사채|사채및차입금|차입금및사채|기업어음)$/.test(label(row.account_nm))) face.loans.push(amount);
  }
  const funding = peerFundingBalances(notes, face);
  const categories = peerLiabilityCategories(notes, face);
  const carrying = peerDebtCarryingBalances(notes, face, quarter===4);
  const financingNote = peerFundingNoteBalances(notes, face);
  const tagged = original?.enrichNotes ? peerTaggedDebtNotes(original.xml,scope,year,quarter,face) : null;
  const balanceRows = raw.filter(row=>row.sj_div==="BS");
  const reconciled = notes.length ? peerReconciledDebtAmounts(notes,balanceRows.flatMap(row=>{
    const won=value(row,false);
    return won==null||won<0?[]:[{label:row.account_nm,id:idOf(row.account_id),won}];
  })) : null;
  const splitFace={loans:[] as number[],bonds:[] as number[]};
  for(const row of balanceRows){
    const amount=value(row,false);
    if(amount==null||amount<0)continue;
    if(/^(?:단기|장기|비유동|유동|유동성)?(?:일반|교환|전환|신주인수권부|전자단기)?사채$/.test(label(row.account_nm)))splitFace.bonds.push(amount);
    if(/^(?:단기|장기|유동성장기)차입금$/.test(label(row.account_nm)) ||
      /^CurrentPortionOfNoncurrentLoansReceived$/.test(idOf(row.account_id)))splitFace.loans.push(amount);
  }
  const reportedDebt=face.loans.reduce((total,amount)=>total+amount,0);
  const separated=[...splitFace.loans,...splitFace.bonds].reduce((total,amount)=>total+amount,0);
  const split=reportedDebt<=separated&&!balanceRows.some(row=>/기업어음|금융리스채무|차입부채/.test(row.account_nm)&&(value(row,false)??0)>0)
    ? peerSeparateLoanAndBondNotes(notes,splitFace,quarter===4) : null;
  const positiveLoan = balanceRows.some(row=>/차입금|차입부채|사채|기업어음|전자단기사채/.test(row.account_nm) &&
    (value(row,false)??0)>0) || face.loans.some(amount=>amount>0);
  const positiveLease = balanceRows.some(row=>/리스\s*(?:부채|채무)/.test(row.account_nm) &&
    (value(row,false)??0)>0) || face.leases.some(amount=>amount>0);
  const zeros = original?.enrichNotes && !(positiveLoan && positiveLease)
    ? peerZeroFundingBalances(original.xml,scope,quarter===4,notes) : null;
  const missingLoanZero = !positiveLoan && (zeros?.loans ||
    bs(["차입금(사채포함)","사채및차입금","차입금및사채합계","차입금과사채합계"])===0);
  const missingLeaseZero = !positiveLease && (zeros?.leases || bs(["리스부채합계","리스부채총계"])===0);
  const loansAndBonds = funding?.loans ?? peerLoansAndBonds(notes, face.loans) ?? categories.loans ??
    (extraDebt ? null : bs(["차입금및사채", "차입금과사채"]) ?? completeSum(short, long, longBonds, currentDue)) ?? carrying.loans ?? financingNote.loans ?? split ?? tagged?.loans ?? reconciled?.loans ??
    (missingLoanZero ? 0 : null);
  const leases = funding?.leases ?? completeSum(base.values.currentLeases, base.values.longLeases) ?? categories.leases ??
    peerLeaseBalance(notes, face.leases) ?? carrying.leases ?? financingNote.leases ?? tagged?.leases ?? reconciled?.leases ?? (missingLeaseZero ? 0 : null);
  const financingDebtMaximum = (loansAndBonds==null||leases==null) && financingNote.maximum!=null &&
    financingNote.maximum>=(loansAndBonds??0)+(leases??0) ? financingNote.maximum : null;
  return { year, quarter, end: base.periodEnd, scope, receipt: base.receipt, filedAt: base.filedAt, fetchedAt: base.fetchedAt,
    current, prior, cash: base.values.cash, shortProducts, longProducts, loansAndBonds, leases,
    ...(financingDebtMaximum!=null&&{financingDebtMaximum}), audit: [], source: "DART_API" };
}
