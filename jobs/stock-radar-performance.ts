import { krxCloseAt, krxCloseTime } from "@/config/market-calendar";
import { atomicJson } from "@/lib/atomic-json";
import { localDate, shiftDate } from "@/lib/market/market-hours";
import { readKrxCashIndexPublication } from "@/lib/sources/krx-cash-index-publication";
import { fetchKrxDailyObservationRange } from "@/lib/sources/krx-daily-prices";
import { readVerifiedPerformance, verifiedPerformancePath } from "@/lib/stock-changes/verification-report";
import { listVerifiedPublications } from "@/lib/stock-changes/verified-publication";
import { collectVerifiedPerformance, verificationHorizons, verificationSchedule } from "@/lib/stock-changes/verified-performance";

async function main() {
  const now = new Date();
  const retryOlder = process.argv.includes("--retry-older");
  const recentTarget = shiftDate(localDate(now.getTime()), -30);
  const markets = {
    KOSPI: readKrxCashIndexPublication("KOSPI").then(result => result.points).catch(() => []),
    KOSDAQ: readKrxCashIndexPublication("KOSDAQ").then(result => result.points).catch(() => []),
  };
  const cohorts = (await Promise.all((["1", "5"] as const).map(period => listVerifiedPublications(period)))).flat();
  let updated = 0;
  async function loadStock(code: string, from: string, through: string) {
    const deadline = AbortSignal.timeout(8500);
    return fetchKrxDailyObservationRange(code, from, through, (resource, options) => fetch(resource, {
      ...options,
      signal: options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
    }));
  }
  for (const cohort of cohorts) {
    const { entry, targets } = verificationSchedule(cohort.publishedAt);
    const candidates = [...cohort.recommendations.buy, ...cohort.recommendations.sell].filter(row => row.market);
    if (!entry || !candidates.length) continue;
    const saved = await readVerifiedPerformance(cohort);
    const needsCollection = verificationHorizons.some(({ key }) => {
      const target = targets[key];
      return target && krxCloseTime(target) === "15:30" && (retryOlder || target >= recentTarget) && krxCloseAt(target) <= now.getTime() &&
        (saved?.entry !== entry || saved.targets[key] !== target || candidates.some(candidate => !saved.rows[candidate.code]?.[key]));
    });
    if (!needsCollection) continue;
    const calculated = await collectVerifiedPerformance(cohort, now, loadStock, market => markets[market], saved ?? undefined);
    if (!Object.values(calculated.rows).some(row => Object.keys(row).length) && !saved) continue;
    if (JSON.stringify(calculated) === JSON.stringify(saved)) continue;
    await atomicJson(verifiedPerformancePath(cohort), calculated);
    updated++;
  }
  console.log(`Updated ${updated} radar cohorts with verified market-relative returns.`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
