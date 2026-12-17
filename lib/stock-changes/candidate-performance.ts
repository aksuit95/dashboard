import { readFile } from "node:fs/promises";
import { krxCloseTime, KR_UNCONFIRMED } from "@/config/market-calendar";
import { atomicJson } from "@/lib/atomic-json";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { fetchKrxDailyObservationRange } from "@/lib/sources/krx-daily-prices";
import { performanceTargets, returnsFromRecommendation, sectorPerformanceColumns } from "./recommendation-performance";

export type CandidateDay = { date: string; rows: readonly { code: string; close?: number | null }[] };
type Horizon = (typeof sectorPerformanceColumns)[number]["key"];
type Targets = Record<Horizon, string | null>;
type Returns = Partial<Record<Horizon, number>>;
type Cohort = { date: string; basis: string; targets: Targets; basisCloses: Record<string, number>; rows: Record<string, Returns> };
type Publication = {
  version: 2; exchange: "KRX"; priceTime: "15:30 KST"; asOf: string; days: Cohort[];
  entryBasis: "recommendation-close";
};

export async function readCandidatePerformance(path: string): Promise<Publication | null> {
  try {
    const value: Publication = JSON.parse(await readFile(path, "utf8"));
    return value.version === 2 && value.entryBasis === "recommendation-close" && value.exchange === "KRX" && value.priceTime === "15:30 KST" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value.asOf) && Array.isArray(value.days) ? value : null;
  } catch { return null; }
}

function schedule(date: string, asOf: string) {
  const targets = performanceTargets(date, asOf);
  return { basis: date, targets: { day1: targets.day1, day5: targets.day5, day20: targets.day20 } };
}

function standard(date: string | null): date is string {
  return Boolean(date && krxCloseTime(date) === "15:30" && !KR_UNCONFIRMED[date]);
}

async function loadPrices(code: string, from: string, through: string) {
  const deadline = AbortSignal.timeout(10_000);
  return fetchKrxDailyObservationRange(code, from, through, (resource, options) => fetch(resource, {
    ...options,
    signal: options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
  }));
}

// Collect only completed observations still missing from this date's stored candidates.
export async function saveCandidatePerformance(path: string, days: CandidateDay[], now = new Date(), load = loadPrices) {
  const asOf = reviewedCloseSession(now, 0);
  const previous = await readCandidatePerformance(path);
  const old = new Map(previous?.days.map(day => [day.date, day]));
  const requests = new Map<string, {
    from: string; through: string;
    tasks: { cohort: Cohort; code: string; expectedClose?: number | null; missing: Horizon[] }[];
  }>();
  const cohorts: Cohort[] = days.map(day => {
    const { basis, targets } = schedule(day.date, asOf);
    const cohort: Cohort = { date: day.date, basis, targets, basisCloses: {}, rows: {} };
    const prior = old.get(day.date);
    if (!standard(basis)) return cohort;
    for (const { code, close: expectedClose } of day.rows) {
      const row: Returns = {};
      const missing: Horizon[] = [];
      const priorClose = prior?.basisCloses?.[code];
      const sameBasis = prior?.basis === basis && typeof priorClose === "number" && priorClose > 0 &&
        (expectedClose == null || expectedClose === priorClose);
      if (sameBasis) cohort.basisCloses[code] = priorClose;
      for (const { key } of sectorPerformanceColumns) {
        const target = targets[key];
        if (!standard(target) || target > asOf) continue;
        const saved = prior?.rows?.[code]?.[key];
        if (sameBasis && prior?.targets[key] === target && typeof saved === "number" && Number.isFinite(saved)) {
          row[key] = saved;
        } else missing.push(key);
      }
      cohort.rows[code] = row;
      if (!missing.length) continue;
      const through = targets[missing.at(-1)!]!;
      const request = requests.get(code) ?? { from: basis, through, tasks: [] };
      if (basis < request.from) request.from = basis;
      if (through > request.through) request.through = through;
      request.tasks.push({ cohort, code, expectedClose, missing });
      requests.set(code, request);
    }
    return cohort;
  });

  const queue = requests.entries();
  async function worker() {
    for (const [code, { from, through, tasks }] of queue) {
      const observations = await load(code, from, through).catch(() => []);
      for (const { cohort, expectedClose, missing } of tasks) {
        const basis = cohort.basis!;
        const close = observations.find(row => row.date === basis)?.close;
        if (close == null || close <= 0 || (expectedClose != null && expectedClose !== close)) continue;
        cohort.basisCloses[code] = close;
        const returns = returnsFromRecommendation(basis, close ?? NaN, asOf,
          { ...cohort.targets, latest: asOf }, observations);
        for (const key of missing) {
          const result = returns[key];
          if (typeof result === "number" && Number.isFinite(result)) cohort.rows[code][key] = result;
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, requests.size) }, worker));
  const publication: Publication = { version: 2, entryBasis: "recommendation-close", exchange: "KRX", priceTime: "15:30 KST", asOf, days: cohorts };
  if (JSON.stringify(publication) !== JSON.stringify(previous)) await atomicJson(path, publication);
  return publication;
}

export function summarizeCandidatePerformance(days: CandidateDay[], publication: Publication | null, direction: "buy" | "sell" = "buy") {
  if (!days.length || !publication) return null;
  const total = days.reduce((sum, day) => sum + day.rows.length, 0);
  const saved = new Map(publication.days.map(day => [day.date, day]));
  const periods = sectorPerformanceColumns.map(({ key, label }) => {
    const values: number[] = [];
    let pending = 0, missing = 0;
    for (const day of days) {
      const { basis, targets } = schedule(day.date, publication.asOf);
      const target = targets[key];
      const cohort = saved.get(day.date);
      for (const { code, close } of day.rows) {
        if (target && target > publication.asOf) { pending++; continue; }
        const value = cohort?.rows?.[code]?.[key];
        if (standard(basis) && standard(target) && cohort?.basis === basis && (close == null || cohort.basisCloses[code] === close) &&
          cohort.targets[key] === target && typeof value === "number" && Number.isFinite(value)) values.push(value);
        else missing++;
      }
    }
    const count = values.length;
    const wins = values.filter(value => direction === "buy" ? value > 0 : value < 0).length;
    return { key, label, count, wins, pending, missing,
      mean: count ? values.reduce((sum, value) => sum + value, 0) / count : null,
      winRate: count ? wins / count * 100 : null };
  });
  return { from: days[0].date, through: days.at(-1)!.date, asOf: publication.asOf, total, periods };
}
