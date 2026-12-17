import { hasKrxCalendar, KR_HOLIDAYS, KR_UNCONFIRMED, krxCloseTime } from "@/config/market-calendar";
import { shiftDate } from "@/lib/market/market-hours";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { fetchKrxDailyObservationRange } from "@/lib/sources/krx-daily-prices";
import type { RecommendationHistory } from "./recommendation-history";
import { median, positive, percent } from "./rank";
import { minimumSectorComparison, type LeadingSector } from "./sector-leadership";

export const sectorPerformanceColumns = [
  { key: "day1", label: "1거래일" }, { key: "day5", label: "5거래일" },
  { key: "day20", label: "20거래일" },
] as const;
export const performanceColumns = [...sectorPerformanceColumns, { key: "latest", label: "최신" }] as const;
type Period = typeof performanceColumns[number]["key"];
type Targets = Record<Period, string | null>;
export type PerformanceValues = Record<Period, number | null>;
type Observation = Awaited<ReturnType<typeof fetchKrxDailyObservationRange>>[number];
type LoadObservations = (code: string, from: string, through: string) => Promise<Observation[]>;
type SectorPeriod = typeof sectorPerformanceColumns[number]["key"];
type SectorPeriodResult = { median: number | null; count: number; up: number };
type SectorReturns = {
  total: number;
  periods: Record<SectorPeriod, SectorPeriodResult>;
};

function tradingDay(date: string) {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return hasKrxCalendar(date) && weekday > 0 && weekday < 6 && !KR_HOLIDAYS[date];
}

const standardClose = (date: string) => krxCloseTime(date) === "15:30" && !KR_UNCONFIRMED[date];

export function performanceTargets(date: string, asOf: string): Targets {
  const sessions: string[] = [];
  for (let day = shiftDate(date, 1); sessions.length < 20 && hasKrxCalendar(day); day = shiftDate(day, 1)) {
    if (tradingDay(day)) sessions.push(day);
  }
  return { day1: sessions[0] ?? null, day5: sessions[4] ?? null, day20: sessions[19] ?? null, latest: asOf };
}

export function returnsFromRecommendation(basis: string, close: number, asOf: string, targets: Targets, observations: Observation[]): PerformanceValues {
  const prices = new Map<string, number>();
  if (standardClose(basis) && positive(close) && observations.some(row => row.date === basis && row.close === close)) {
    let previous = close;
    for (const row of observations) {
      if (row.date <= basis || row.date > asOf || !tradingDay(row.date) || !positive(row.close)) continue;
      // Compare raw closes only while the exchange reference confirms price continuity.
      if (row.reference !== previous) break;
      previous = row.close;
      if (standardClose(row.date)) prices.set(row.date, row.close);
    }
  }
  const value = (date: string | null) => {
    const price = date && prices.get(date);
    return typeof price === "number" ? percent(price, close) : null;
  };
  return { day1: value(targets.day1), day5: value(targets.day5), day20: value(targets.day20), latest: value(targets.latest) };
}

function sectorReturns(row: LeadingSector, basis: string, asOf: string, targets: Targets, history: ReadonlyMap<string, Observation[]>): SectorReturns | null {
  if (!row.basisStocks) return null;
  const returns = row.basisStocks.map(stock => returnsFromRecommendation(basis, stock.close, asOf, targets, history.get(stock.code) ?? []));
  const total = returns.length;
  const summarize = (period: SectorPeriod) => {
    const values = returns.map(result => result[period]).filter(value => value !== null);
    return {
      median: values.length >= minimumSectorComparison(total) ? median(values) : null,
      count: values.length, up: values.filter(value => value > 0).length,
    };
  };
  return { total, periods: { day1: summarize("day1"), day5: summarize("day5"), day20: summarize("day20") } };
}

export async function loadRecommendationPerformance(snapshot: RecommendationHistory, now = new Date(),
  load: LoadObservations = fetchKrxDailyObservationRange) {
  let asOf: string;
  try { asOf = reviewedCloseSession(now, 0); }
  catch { return null; }
  const targets = performanceTargets(snapshot.date, asOf);
  const stocks = [...snapshot.recommendations.buy, ...snapshot.recommendations.sell].map(row => row.stock);
  const sectors = snapshot.sectorLeadership?.leaders ?? [];
  const requests = new Map<string, string>();
  if (asOf > snapshot.date) for (const { code } of stocks) requests.set(code, asOf);
  const sectorThrough = sectorPerformanceColumns.map(({ key }) => targets[key]).findLast(date => date && date <= asOf);
  if (sectorThrough) for (const row of sectors) for (const { code } of row.basisStocks ?? []) {
    if (!requests.has(code)) requests.set(code, sectorThrough);
  }
  const queue = requests.entries();
  const history = new Map<string, Observation[]>();
  const budget = AbortSignal.timeout(10_000);
  async function fetchHistory() {
    for (const [code, through] of queue) {
      if (budget.aborted) break;
      const rows = await load(code, snapshot.date, through).catch(() => []);
      history.set(code, rows);
    }
  }
  await Promise.all(Array.from({ length: Math.min(20, requests.size) }, fetchHistory));
  const byCode = new Map(stocks.map(stock => [stock.code,
    returnsFromRecommendation(snapshot.date, stock.close ?? NaN, asOf, targets, history.get(stock.code) ?? [])]));
  const bySector = new Map(sectors.map(row => [row.sector, sectorReturns(row, snapshot.date, asOf, targets, history)]));
  // The contrarian study enters at the next session's close. Reuse the same KRX observations.
  const nextClose = snapshot.period ? null : nextClosePerformance(targets.day1, asOf,
    snapshot.recommendations.sell.map(row => row.stock.code), history);
  return { asOf, targets, byCode, bySector, nextClose };
}

function nextClosePerformance(basis: string | null, asOf: string, codes: string[], history: ReadonlyMap<string, Observation[]>) {
  if (!basis) return null;
  const targets = performanceTargets(basis, asOf);
  const byCode = new Map<string, PerformanceValues>();
  for (const code of codes) {
    const rows = history.get(code) ?? [];
    const close = rows.find(row => row.date === basis)?.close;
    byCode.set(code, returnsFromRecommendation(basis, close ?? NaN, asOf, targets, rows));
  }
  return { basis, targets, asOf, byCode };
}

// Replayed picks predate the daily recommendation archive. Never invent a published ranking.
export async function loadContrarianPerformance(date: string, codes: string[], now = new Date(),
  load: LoadObservations = fetchKrxDailyObservationRange) {
  let asOf: string;
  try { asOf = reviewedCloseSession(now, 0); }
  catch { return null; }
  const basis = performanceTargets(date, asOf).day1;
  const history = new Map<string, Observation[]>();
  if (basis && basis < asOf) await Promise.all(codes.map(async code => {
    history.set(code, await load(code, date, asOf).catch(() => []));
  }));
  return nextClosePerformance(basis, asOf, codes, history);
}

export type RecommendationPerformance = NonNullable<Awaited<ReturnType<typeof loadRecommendationPerformance>>>;

export function summarizePerformance(codes: string[], period: Period, values: RecommendationPerformance["byCode"]) {
  const returns = codes.flatMap(code => {
    const value = values.get(code)?.[period];
    return typeof value === "number" ? [value] : [];
  });
  return {
    count: returns.length, mean: returns.length ? returns.reduce((sum, value) => sum + value, 0) / returns.length : null,
    up: returns.filter(value => value > 0).length, down: returns.filter(value => value < 0).length,
  };
}

export function performanceStatus(period: Period, basis: string, { targets, asOf }: Pick<RecommendationPerformance, "targets" | "asOf">) {
  const date = targets[period];
  if (!date) return "일정 미확인";
  if (date > asOf || date <= basis) return "마감 대기";
  return "종가 결측";
}
