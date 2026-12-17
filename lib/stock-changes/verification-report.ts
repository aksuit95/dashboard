import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { krxCloseAt } from "@/config/market-calendar";
import { readKrxCashIndexPublication } from "@/lib/sources/krx-cash-index-publication";
import type { RecommendationHistory } from "./recommendation-history";
import type { RecommendationPerformance } from "./recommendation-performance";
import { median, percent, positive } from "./rank";
import {
  isValidVerificationReturn, verificationHorizons, verificationSchedule, type VerificationHorizon, type VerifiedPerformance,
} from "./verified-performance";
import { listVerifiedPublications, type VerifiedPublication } from "./verified-publication";

const sides = ["buy", "sell"] as const;
const summaryKeys = verificationHorizons.map(({ key }) => key);
export const verifiedPerformanceDirectory = "data/stock-changes/verified-performance";

export function verifiedPerformancePath(publication: VerifiedPublication, root = process.cwd()) {
  return join(root, verifiedPerformanceDirectory, publication.period, `${publication.date}.json`);
}

export async function readVerifiedPerformance(publication: VerifiedPublication, root = process.cwd()): Promise<VerifiedPerformance | null> {
  try {
    const saved = JSON.parse(await readFile(verifiedPerformancePath(publication, root), "utf8")) as VerifiedPerformance;
    if (!saved || saved.version !== 1 || saved.period !== publication.period || saved.date !== publication.date ||
      saved.commit !== publication.commit || !saved.rows || !saved.targets) return null;
    return saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

export function summarizeVerificationReport(publications: VerifiedPublication[], results: (VerifiedPerformance | null)[], date?: string, now = new Date()) {
  const nowMs = now.getTime();
  const bucket = () => ({ total: 0, due: 0, unscheduled: 0, values: [] as number[] });
  function buckets() {
    return { day1: bucket(), day5: bucket(), day20: bucket() };
  }
  const firstTargets: VerifiedPerformance["targets"] = { day1: null, day5: null, day20: null };
  const overall = { buy: buckets(), sell: buckets() };
  function select(publication: VerifiedPublication, result: VerifiedPerformance | null) {
    const { entry, targets } = verificationSchedule(publication.publishedAt);
    const matching = result?.entry === entry ? result : null;
    function collect(side: typeof sides[number]) {
      return publication.recommendations[side].map(candidate => {
        const values: VerifiedPerformance["rows"][string] = {};
        for (const key of summaryKeys) {
          const summary = overall[side][key];
          summary.total++;
          const target = targets[key];
          if (!target) {
            summary.unscheduled++;
            continue;
          }
          const first = firstTargets[key];
          if (!first || target < first) firstTargets[key] = target;
          if (!(krxCloseAt(target) <= nowMs)) continue;
          summary.due++;
          const value = matching?.targets[key] === target ? matching.rows[candidate.code]?.[key] : null;
          if (candidate.market && isValidVerificationReturn(value)) {
            values[key] = value;
            summary.values.push(value.excess);
          }
        }
        return { ...candidate, values };
      });
    }
    return { publication, entry, targets, bySide: { buy: collect("buy"), sell: collect("sell") } };
  }
  let selected: ReturnType<typeof select> | null = null;
  for (const [index, publication] of publications.entries()) {
    const result = results[index] ?? null;
    const matching = result?.commit === publication.commit && result.date === publication.date && result.period === publication.period ? result : null;
    const cohort = select(publication, matching);
    if (publication.date === date) selected = cohort;
  }
  function summarize(side: typeof sides[number], key: VerificationHorizon) {
    const { total, due, unscheduled, values } = overall[side][key];
    return { total, due, unscheduled, paired: values.length, median: values.length ? median(values) : null };
  }
  const bySide = (side: typeof sides[number]) => ({
    day1: summarize(side, "day1"), day5: summarize(side, "day5"), day20: summarize(side, "day20"),
  });
  return { firstTargets, publications: publications.length, periods: { buy: bySide("buy"), sell: bySide("sell") }, selected };
}

export async function loadVerificationReport(period: VerifiedPublication["period"], date?: string, now = new Date()) {
  const publications = await listVerifiedPublications(period);
  const results = await Promise.all(publications.map(publication => readVerifiedPerformance(publication)));
  return summarizeVerificationReport(publications, results, date, now);
}

export type VerificationReport = Awaited<ReturnType<typeof loadVerificationReport>>;

export async function archivedMarketPerformance(snapshot: RecommendationHistory, performance: NonNullable<RecommendationPerformance["nextClose"]>) {
  const indices = new Map(await Promise.all((["KOSPI", "KOSDAQ"] as const).map(async market => {
    const points = await readKrxCashIndexPublication(market).then(data => data.points).catch(() => []);
    return [market, new Map(points.map(point => [point.date, point.value]))] as const;
  })));
  const entry = performance.basis;
  const targets = performance.targets;
  function collect(side: typeof sides[number]) {
    return snapshot.recommendations[side].map(({ rank, stock }) => {
      const { code, name, market } = stock;
      const prices = indices.get(market);
      const base = prices?.get(entry);
      const values: VerifiedPerformance["rows"][string] = {};
      for (const key of summaryKeys) {
        const target = targets[key];
        const change = performance.byCode.get(code)?.[key];
        if (!target || target > performance.asOf || !Number.isFinite(change) || change == null) continue;
        const close = prices?.get(target);
        if (!positive(base) || !positive(close)) continue;
        const benchmark = percent(close, base);
        values[key] = { stock: change, market: benchmark, excess: change - benchmark };
      }
      return { rank, code, name, market, values };
    });
  }
  return { entry, targets, bySide: { buy: collect("buy"), sell: collect("sell") } };
}
