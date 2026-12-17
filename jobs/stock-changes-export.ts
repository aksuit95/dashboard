import { saveFiveContrarian } from "@/lib/stock-changes/five-contrarian";
import { saveContrarian } from "@/lib/stock-changes/contrarian-history";
import { saveContrarianPerformance } from "@/lib/stock-changes/contrarian-performance";
import { saveRankingPerformance } from "@/lib/stock-changes/ranking-performance";
import { atomicJson } from "@/lib/atomic-json";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { loadChangeBoard } from "@/lib/stock-changes/board";
import { refreshPublishedPositioning } from "@/lib/stock-changes/positioning-refresh";
import { captureScoreDay, preferScoreDay, readScorePublication, retainTrendCoverage, scoreDaysAsOf, scorePath } from "@/lib/stock-changes/publication";
import { readRecommendationHistory, saveFiveSessionRecommendationHistory, saveRecommendationHistory, type RecommendationHistory } from "@/lib/stock-changes/recommendation-history";
import { comparisonCoverage, type ScoreDay } from "@/lib/stock-changes/recommendations";

function premarketReadiness(
  date: string, days: ReadonlyMap<string, ScoreDay>, archived: Pick<RecommendationHistory, "date" | "previous"> | null,
) {
  const current = days.get(date);
  const previous = current?.previous ? days.get(current.previous) : undefined;
  const comparison = current && previous ? comparisonCoverage(current, previous) : null;
  const priorFlow = new Set(previous?.coverage.flow);
  const flow = current?.coverage.flow.filter(code => priorFlow.has(code) &&
    current.prices[code] && current.prices[code][0] === previous?.prices[code]?.[1]).length ?? 0;
  const missing = [];
  if (!comparison?.prices) missing.push("KRX 15:30 종가");
  if (!flow) missing.push("투자자별 수급");
  if (!comparison?.short) missing.push("공매도");
  if (!comparison?.lending) missing.push("대차잔고");
  if (!comparison?.activity) missing.push("확정 거래대금");
  if (archived?.date !== date || archived.previous !== previous?.date) missing.push("날짜별 순위 저장");
  return { date, ready: !missing.length, missing, flow, comparison };
}

async function main() {
  const publication = await readScorePublication();
  const now = new Date();
  if (process.argv.includes("--check-before-open")) {
    const date = reviewedCloseSession(now, 0);
    const archived = await readRecommendationHistory(date);
    console.log(JSON.stringify(premarketReadiness(date, scoreDaysAsOf(publication.sessions, now), archived)));
    return;
  }
  async function store(day: ScoreDay) {
    publication.sessions = [...publication.sessions.filter(row => row.date !== day.date), day]
      .sort((a, b) => a.date.localeCompare(b.date)).slice(-10);
    await atomicJson(scorePath, publication);
  }

  if (!process.argv.includes("--history-only")) {
    const positioningOnly = process.argv.includes("--positioning-only");
    const observed = publication.sessions.filter(day => Date.parse(day.capturedAt) <= now.getTime());
    // A late source can refresh yesterday during today's session. Start a new
    // daily capture only at or after the regular 16:30 publication cutoff.
    const refreshDate = positioningOnly ? reviewedCloseSession(now, 60) : null;
    const savedForRefresh = observed.find(day => day.date === refreshDate);
    if (savedForRefresh) {
      const previous = observed.find(day => day.date === savedForRefresh.previous);
      const refreshed = await refreshPublishedPositioning(savedForRefresh, previous, now);
      console.log(`${refreshed.date} 포지션 갱신 확인 · 수급 ${refreshed.coverage.flow.length} · 공매도 ${refreshed.coverage.short.length} · 대차 ${refreshed.coverage.lending?.length ?? 0} · ${refreshed === savedForRefresh ? "점수 입력 변화 없음" : "점수 재계산"}`);
      if (refreshed !== savedForRefresh) await store(refreshed);
    } else if (!positioningOnly || refreshDate === reviewedCloseSession(now, 0)) {
      const savedPrices = new Map(observed.map(day => [day.date, day.prices]));
      const board = await loadChangeBoard(now, savedPrices);
      const day = captureScoreDay(board);
      if (day) {
        console.log(`${day.date} KRX 15:30 · ${Object.keys(day.prices).length}/${board.universe} 종목 종가 비교 · 거래대금 ${day.coverage.activity?.length ?? 0} · 공매도 ${day.coverage.short.length} · 대차 ${day.coverage.lending?.length ?? 0}`);
        const saved = publication.sessions.find(row => row.date === day.date);
        if (preferScoreDay(day, saved)) await store(retainTrendCoverage(day, saved));
        else if (saved) {
          const previous = observed.find(item => item.date === saved.previous);
          const refreshed = await refreshPublishedPositioning(saved, previous, now);
          if (refreshed !== saved) await store(refreshed);
        }
      }
    }
  }
  const days = scoreDaysAsOf(publication.sessions, now);
  const [savedDates, savedWeeklyDates] = await Promise.all([
    saveRecommendationHistory(days, now), saveFiveSessionRecommendationHistory(days, now),
  ]);
  // A missing optional flow archive must not block the normal rankings.
  await saveContrarian([...days.keys()]).catch(error => console.error("역발상 매수 저장 실패", error));
  await saveFiveContrarian(days).catch(error => console.error("5거래일 역발상 저장 실패", error));
  await saveContrarianPerformance(now).catch(error => console.error("역발상 성과 저장 실패", error));
  for (const period of ["1", "5"] as const) {
    await saveRankingPerformance(period, now).catch(error => console.error(`${period}거래일 순위 성과 저장 실패`, error));
  }
  if (savedDates.length) console.log(`매수·매도 순위 저장 · ${savedDates.join(", ")}`);
  if (savedWeeklyDates.length) console.log(`5거래일 매수·매도 순위 저장 · ${savedWeeklyDates.join(", ")}`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
