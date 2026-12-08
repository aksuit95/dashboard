import { hasKrxCalendar, KR_HOLIDAYS, KR_UNCONFIRMED, krxCloseTime } from "@/config/market-calendar";
import { shiftDate } from "@/lib/market/market-hours";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { fetchKrxDailyObservationRange } from "@/lib/sources/krx-daily-prices";
import type { RecommendationHistory } from "./recommendation-history";
import { positive, percent } from "./rank";

export const performanceColumns = [
  { key: "day1", label: "1거래일" }, { key: "day5", label: "5거래일" },
  { key: "day20", label: "20거래일" }, { key: "latest", label: "최신" },
] as const;
type Period = typeof performanceColumns[number]["key"];
type Targets = Record<Period, string | null>;
export type PerformanceValues = Record<Period, number | null>;
type Observation = Awaited<ReturnType<typeof fetchKrxDailyObservationRange>>[number];
type LoadObservations = (code: string, from: string, through: string) => Promise<Observation[]>;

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

export async function loadRecommendationPerformance(snapshot: RecommendationHistory, now = new Date(),
  load: LoadObservations = fetchKrxDailyObservationRange) {
  let asOf: string;
  try { asOf = reviewedCloseSession(now, 0); }
  catch { return null; }
  const targets = performanceTargets(snapshot.date, asOf);
  const stocks = [...snapshot.recommendations.buy, ...snapshot.recommendations.sell].map(row => row.stock);
  const observations = await Promise.all(stocks.map(async stock => {
    const rows = asOf > snapshot.date ? await load(stock.code, snapshot.date, asOf).catch(() => []) : [];
    return [stock.code, returnsFromRecommendation(snapshot.date, stock.close ?? NaN, asOf, targets, rows)] as const;
  }));
  return { asOf, targets, byCode: new Map(observations) };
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

export function performanceStatus(period: Period, basis: string, { targets, asOf }: RecommendationPerformance) {
  const date = targets[period];
  if (!date) return "일정 미확인";
  if (date > asOf || date <= basis) return "마감 대기";
  return "종가 결측";
}
