import { formatNumber } from "@/lib/format";
import { analyzeValue } from "./analyze";
import type { ValuePublication, ValueReport } from "./model";

type Analysis = NonNullable<ReturnType<typeof analyzeValue>>;
export type StrengthMetric = "fcfYield" | "cashConversion" | "retentionTest" | "incrementalRoe";
export type StrengthEvidence = { text: string; filings: { receipt: string; end: string }[] };

const won = (value: number) => `${formatNumber(value / 1e8, Math.abs(value) < 1e9 ? 1 : 0)}억원`;
const yearToDate = (report: ValueReport) => report.quarter === 4 ? "연간" : `${report.quarter}분기 누적`;

// Segment amounts are taken from the reporting and comparative columns of the
// cited consolidated filing. A different receipt or scope needs fresh evidence.
const segmentNotes: Partial<Record<string, { name: string; current: number; prior?: number; measure?: string }>> = {
  "20261113001333": { name: "반도체 부문", current: 263_101_000_000 },
  "20261116001232": { name: "화공 부문", prior: 320_964_000_000, current: 487_995_000_000 },
  "20261113001551": { name: "백화점 부문", prior: 278_171_002_000, current: 423_773_784_000 },
  "20261116001482": { name: "DS 부문", prior: 8_446_981_000_000, current: 249_395_770_000_000 },
  "20261116001414": { name: "화장품 사업", prior: 267_703_000_000, current: 344_987_000_000 },
  "20261113001379": { name: "섬유 부문", prior: 133_321_000_000, current: 339_596_000_000, measure: "계속영업이익" },
  "20261113001529": { name: "반도체 제조 부문", prior: 51_183_096_000, current: 213_174_817_000 },
  "20261116001850": { name: "제품제조 부문", prior: 87_943_474_000, current: 132_676_582_000 },
};

function cashNote(analysis: Analysis, workingOnly: boolean) {
  const rows = analysis.report.current.adjustments?.rows ?? [];
  const working = /^(?:매출채권|매입채무|재고자산|초과청구공사|선수금|계약부채|계약자산)/;
  return rows.filter(row => row.won > 0 && (working.test(row.label) || (!workingOnly &&
    /^(?:사용권자산감가상각비|감가상각비|무형자산상각비|파생상품평가손실|확정계약평가손실|외화환산손실)/.test(row.label.replace(/\s/g, "")))))
    .sort((a, b) => b.won - a.won)[0];
}

function filingRefs(reports: ValueReport[]) {
  return [...new Map(reports.map(({ receipt, end }) => [receipt, { receipt, end }])).values()]
    .sort((a, b) => b.end.localeCompare(a.end));
}

export function selectionEvidence(data: ValuePublication, a: Analysis, marketDate: string): Partial<Record<StrengthMetric, StrengthEvidence>> {
  const period = yearToDate(a.report);
  const comparison = analyzeValue({ ...data, reports: data.reports.filter(report => report.end <= a.start) }, a.report.scope, "ttm", marketDate);
  const previous = comparison?.report.end === a.start ? comparison : null;
  const filed = a.inputs.map(input => input.report);
  const ttm = (text: string, compared = false): StrengthEvidence => ({ text,
    filings: filingRefs(compared && previous ? [...filed, ...previous.inputs.map(input => input.report)] : filed) });
  const note = (text: string): StrengthEvidence => ({ text, filings: filingRefs([a.report]) });
  const segment = a.report.scope === "CFS" ? segmentNotes[a.report.receipt] : undefined;
  const segmentText = segment && `${period} ${segment.name} ${segment.measure ?? "영업이익"}은 ${segment.prior == null
    ? `${won(segment.current)}이었어요` : `전년 동기 ${won(segment.prior)}에서 ${won(segment.current)}으로 늘었어요`}`;
  const result: Partial<Record<StrengthMetric, StrengthEvidence>> = {};

  if (a.cfo != null && a.profit != null) {
    const item = cashNote(a, false);
    if (item) {
      const label = item.label.replace(/\s*(?:에 대한 조정|조정)$/, "");
      result.cashConversion = note(`${period} 현금흐름 주석에서 ${label} ${won(item.won)}이 영업현금흐름 조정에 가산됐어요.`);
    } else {
      result.cashConversion = ttm(`최근 12개월 순이익 ${won(a.profit)}에 영업현금흐름은 ${won(a.cfo)}이었어요.`);
    }
  }

  if (a.cfo != null && a.capex != null && a.fcf != null && a.market) {
    const cash = a.cfo;
    const capex = a.capex;
    if (previous?.cfo != null && previous.capex != null && cash > previous.cfo * 1.15 && capex < previous.capex * .9) {
      result.fcfYield = ttm(`직전 12개월보다 영업현금은 ${won(cash - previous.cfo)} 늘고 유·무형자산 취득액은 ${won(previous.capex - capex)} 줄었어요.`, true);
    } else if (previous?.cfo != null && previous.fcf != null && cash > previous.cfo * 1.2 && a.fcf > previous.fcf) {
      result.fcfYield = ttm(`유·무형자산을 취득하고 남은 현금이 직전 12개월 ${won(previous.fcf)}에서 ${won(a.fcf)}으로 늘었어요.`, true);
    } else {
      const item = cashNote(a, true);
      if (item && item.won >= cash * .18) {
        result.fcfYield = ttm(`${period} ${item.label.replace(/\s*조정$/, "")} ${won(item.won)}이 영업현금흐름 조정에 가산됐고, 최근 12개월 FCF는 ${won(a.fcf)}이었어요.`);
      } else {
        result.fcfYield = ttm(capex <= cash * .35
          ? `최근 12개월 영업현금 ${won(cash)} 중 유·무형자산 취득에 ${won(capex)}을 써 현금 ${won(a.fcf)}이 남았어요.`
          : `최근 12개월 유·무형자산 취득에 ${won(capex)}을 쓴 뒤 남은 현금 ${won(a.fcf)}을 KRX 시가총액 ${won(a.market.marketCap)}과 비교한 수치예요.`);
      }
    }
  }

  if (a.amountRetained != null && a.marketCapChange != null && a.shareholderReturn != null) {
    const market = a.marketCapChange;
    const payout = a.shareholderReturn;
    const retained = a.amountRetained;
    const payoutText = a.buybacks && a.buybacks > 0 && a.dividends && a.dividends > 0
      ? `현금배당 ${won(a.dividends)}과 자사주 취득 ${won(a.buybacks)}`
      : a.buybacks && a.buybacks > 0 ? `자사주 취득액 ${won(a.buybacks)}` : `현금배당 ${won(payout)}`;
    result.retentionTest = ttm(segmentText && market >= payout
      ? `${segmentText}. 이 배수에는 KRX 시가총액 증가분 ${won(market)}이 가장 크게 반영됐어요.`
      : payout >= retained
        ? `최근 12개월 ${payoutText}이 회사에 남긴 이익 ${won(retained)}에 맞먹거나 이를 웃돌았어요.`
        : `최근 12개월 유보이익 ${won(retained)}에 비해 KRX 시가총액 증가분 ${won(market)}${payout > 0 ? `과 ${payoutText}이` : "이"} 배수를 크게 높였어요.`);
  }

  if (a.ownerProfit != null && a.previousProfit != null && a.amountRetained != null) {
    const ownerProfit = a.ownerProfit;
    const previousProfit = a.previousProfit;
    result.incrementalRoe = segmentText && segment?.prior != null
      ? ttm(`${segmentText}. 최근 12개월 지배주주 순이익도 ${won(ownerProfit - previousProfit)} 늘었어요.`, true)
      : ttm(previousProfit < 0 && ownerProfit > 0
        ? `지배주주 순이익이 직전 12개월 ${won(-previousProfit)} 적자에서 최근 12개월 ${won(ownerProfit)} 흑자로 돌아섰어요${a.amountRetained < ownerProfit * .2 ? ` · 유보이익 ${won(a.amountRetained)}` : "."}`
        : `최근 12개월 유보이익 ${won(a.amountRetained)}에 비해 지배주주 순이익이 ${won(previousProfit)}에서 ${won(ownerProfit)}으로 늘어난 폭이 컸어요.`, true);
  }
  return result;
}
