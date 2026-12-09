import { krxCloseAt, krxCloseTime } from "@/config/market-calendar";
import { tradingDay } from "@/lib/market/briefing";
import { localDate, shiftDate } from "@/lib/market/market-hours";
import { readKrxCashIndexPublication } from "@/lib/sources/krx-cash-index-publication";
import { fetchKrxDailyObservationRange } from "@/lib/sources/krx-daily-prices";
import { finite, percent, positive } from "./rank";
import { returnsFromRecommendation } from "./recommendation-performance";
import type { VerifiedPublication } from "./verified-publication";

export const verificationHorizons = [
  { key: "day1", label: "1거래일" }, { key: "day5", label: "5거래일" }, { key: "day20", label: "20거래일" },
] as const;
export type VerificationHorizon = (typeof verificationHorizons)[number]["key"];
type VerificationTargets = Record<VerificationHorizon, string | null>;
type VerificationReturn = { stock: number; market: number; excess: number };
type VerificationRow = Partial<Record<VerificationHorizon, VerificationReturn>>;

export type VerifiedPerformance = {
  version: 1;
  period: "1" | "5";
  date: string;
  commit: string;
  entry: string | null;
  targets: VerificationTargets;
  rows: Record<string, VerificationRow>;
};

type Market = "KOSPI" | "KOSDAQ";
type Candidate = { code: string; market: Market };
type LoadStocks = (code: string, from: string, through: string) => ReturnType<typeof fetchKrxDailyObservationRange>;
type LoadMarket = (market: Market) => Promise<readonly { date: string; value: number }[]>;
const markets: Market[] = ["KOSPI", "KOSDAQ"];

export function verificationSchedule(publishedAt: string): { entry: string | null; targets: VerificationTargets } {
  const timestamp = Date.parse(publishedAt);
  const targets: VerificationTargets = { day1: null, day5: null, day20: null };
  let entry: string | null = null;
  if (!Number.isFinite(timestamp) || !/(?:Z|[+-]\d\d:\d\d)$/i.test(publishedAt)) return { entry, targets };

  const publishedDate = localDate(timestamp);
  const firstPossible = timestamp >= Date.parse(`${publishedDate}T15:30:00+09:00`) ? shiftDate(publishedDate, 1) : publishedDate;
  let elapsed = 0;
  for (let date = firstPossible; elapsed < 20; date = shiftDate(date, 1)) {
    try {
      if (!tradingDay(date)) continue;
    } catch {
      // An unconfirmed session can change both the entry and later horizon dates.
      break;
    }
    if (!entry) {
      if (krxCloseTime(date) === "15:30" && krxCloseAt(date) > timestamp) entry = date;
      continue;
    }
    elapsed++;
    if (elapsed === 1) targets.day1 = date;
    if (elapsed === 5) targets.day5 = date;
    if (elapsed === 20) targets.day20 = date;
  }
  return { entry, targets };
}

async function loadDefaultStocks(code: string, from: string, through: string) {
  const deadline = AbortSignal.timeout(10_000);
  return fetchKrxDailyObservationRange(code, from, through, (resource, options) => fetch(resource, {
    ...options,
    signal: options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
  }));
}

const loadDefaultMarket: LoadMarket = async market => (await readKrxCashIndexPublication(market)).points;

export function isValidVerificationReturn(value: unknown): value is VerificationReturn {
  if (!value || typeof value !== "object") return false;
  const { stock, market, excess } = value as Partial<VerificationReturn>;
  return finite(stock) && finite(market) && finite(excess) && Math.abs(excess - (stock - market)) < 1e-8;
}

export async function collectVerifiedPerformance(
  publication: VerifiedPublication, now: Date,
  loadStocks: LoadStocks = loadDefaultStocks, loadMarket: LoadMarket = loadDefaultMarket,
  previous?: VerifiedPerformance,
): Promise<VerifiedPerformance> {
  const { period, date, commit } = publication;
  const { entry, targets } = verificationSchedule(publication.publishedAt);
  const rows: VerifiedPerformance["rows"] = {};
  const result = { version: 1 as const, period, date, commit, entry, targets, rows };
  if (!entry) return result;
  const basis = entry;
  const candidates = new Map<string, Candidate>();
  for (const { code, market } of [...publication.recommendations.buy, ...publication.recommendations.sell]) {
    if (market === "KOSPI" || market === "KOSDAQ") candidates.set(code, { code, market });
  }

  const samePublication = previous?.version === 1 && previous.commit === commit && previous.period === period &&
    previous.date === date && previous.entry === basis;
  const mature = verificationHorizons.flatMap(({ key }) => {
    const target = targets[key];
    return target && krxCloseTime(target) === "15:30" && krxCloseAt(target) <= now.getTime() ? [{ key, target }] : [];
  });
  const pending = Array.from(candidates.values(), candidate => {
    const prior = samePublication ? previous?.rows?.[candidate.code] : undefined;
    const row: VerificationRow = {};
    const missing = mature.filter(({ key, target }) => {
      const value = prior?.[key];
      if (previous?.targets?.[key] !== target || !isValidVerificationReturn(value)) return true;
      row[key] = value;
      return false;
    });
    if (Object.keys(row).length) rows[candidate.code] = row;
    return { ...candidate, missing };
  }).filter(candidate => candidate.missing.length > 0);

  const benchmarks = new Map(await Promise.all(markets.filter(market => pending.some(candidate => candidate.market === market))
    .map(async market => {
      const prices = new Map((await loadMarket(market).catch(() => [])).map(point => [point.date, point.value]));
      return [market, prices] as const;
    })));
  const requests = pending.flatMap(candidate => {
    const prices = benchmarks.get(candidate.market);
    const anchor = prices?.get(basis);
    if (!positive(anchor)) return [];
    const comparable = candidate.missing.flatMap(({ key, target }) => {
      const value = prices?.get(target);
      return positive(value) ? [{ key, target, marketReturn: percent(value, anchor) }] : [];
    });
    return comparable.length ? [{ code: candidate.code, comparable }] : [];
  });

  const queue = requests.values();
  async function fetchPrices() {
    for (const { code, comparable } of queue) {
      const through = comparable.at(-1)!.target;
      const observations = await loadStocks(code, basis, through).catch(() => []);
      const close = observations.find(row => row.date === basis)?.close;
      if (!positive(close)) continue;
      const returns = returnsFromRecommendation(basis, close, through, { ...targets, latest: null }, observations);
      for (const { key, marketReturn } of comparable) {
        const stock = returns[key];
        if (!finite(stock)) continue;
        const pair = { stock, market: marketReturn, excess: stock - marketReturn };
        if (isValidVerificationReturn(pair)) (rows[code] ??= {})[key] = pair;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, requests.length) }, fetchPrices));
  return result;
}
