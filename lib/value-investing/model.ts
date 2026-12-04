import type { FinancialReport } from "@/lib/financials/types";
import type { ValueUniverse } from "@/config/value-investing";

export const shiftUp = { code: "462870", corpCode: "01384787", name: "시프트업", listedOn: "2024-07-11" } as const;
export type Scope = FinancialReport["scope"];
export type Basis = "ttm" | "annual";
export type ValueCompany = { code: string; name: string; sector: string; market: "KOSPI" | "KOSDAQ"; listedOn: string;
  valuationExcluded?: "금융업" | "리츠" };
export type ValueQuote = {
  date: string; exchange: "KRX"; priceTime: "15:30 KST"; source: "KRX_OPEN_API" | "NAVER_KRX_CLOSE" | "KRX_WEB_VERIFIED";
  close: number; shares: number; marketCap: number; fetchedAt: string;
};
export type Rate = { date: string; percent: number; fetchedAt: string };
export type SourceLine = { label: string; won: number };
export type AuditLine = {
  label: string; statement: "BS" | "CF" | "IS"; api: number; original: number;
};

export const flowLabels = {
  cfo: "영업활동 현금흐름", ppe: "유형자산 취득", intangible: "무형자산 취득",
  profit: "당기순이익", ownerProfit: "지배주주 귀속 순이익", operatingProfit: "영업이익",
  pretaxProfit: "세전순이익", interestReceived: "영업활동 이자 수취", dividendReceived: "영업활동 배당 수취",
  interestPaid: "이자 지급", taxPaid: "법인세 납부", dividends: "현금배당 지급", buybacks: "자기주식 취득",
  investing: "투자활동 현금흐름", financing: "재무활동 현금흐름", fx: "환율 변동 효과",
  financialPurchases: "상각후원가 금융자산 취득", financialDisposals: "상각후원가 금융자산 처분·만기",
  acquisitions: "사업결합 현금 증감", leasePaid: "리스부채 상환",
} as const;
export type FlowKey = keyof typeof flowLabels;
export type Flows = Record<FlowKey, number | null>;
export type CashAdjustments = { depreciation: number; other: number; workingCapital: number; rows: SourceLine[] };
export type StatementFlow = {
  flows: Flows; openingCash: number | null; closingCash: number | null;
  heldForSaleCash?: number | null;
  adjustments: CashAdjustments | null;
};
export type ValueReport = {
  year: number; quarter: FinancialReport["quarter"]; end: string; scope: Scope;
  receipt: string; filedAt: string; fetchedAt: string;
  current: StatementFlow; prior: StatementFlow | null;
  cash: number | null; shortProducts: number | null; longProducts: number | null;
  loansAndBonds: number | null; leases: number | null;
  financingDebtMaximum?: number;
  audit: AuditLine[]; source?: "DART_API" | "DART_ARCHIVE";
};
export type ValuePublication = {
  version: 1; code: string; publishedAt: string;
  reports: ValueReport[]; market: ValueQuote | null; marketDate: string;
  periodQuotes: Record<string, ValueQuote | null>;
  rate: Rate | null; warnings: string[];
};
export type ValueBoard = {
  version: 1; publishedAt: string; marketDate: string; rate: Rate | null;
  membership?: { universe: ValueUniverse; date: string; source: "KRX" | "KRX_ARCHIVE_NAVER_MATCH" };
  stocks: { company: ValueCompany; data: ValuePublication }[];
};

export const dartReportUrl = (receipt: string) => `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${receipt}`;
