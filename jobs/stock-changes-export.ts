import { atomicJson } from "@/lib/atomic-json";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { loadChangeBoard } from "@/lib/stock-changes/board";
import { refreshPublishedPositioning } from "@/lib/stock-changes/positioning-refresh";
import { captureScoreDay, preferScoreDay, readScorePublication, retainTrendCoverage, scoreDaysAsOf, scorePath } from "@/lib/stock-changes/publication";
import { saveRecommendationHistory } from "@/lib/stock-changes/recommendation-history";
import type { ScoreDay } from "@/lib/stock-changes/recommendations";

async function main() {
  const publication = await readScorePublication();
  const now = new Date();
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
      console.log(`${refreshed.date} 공매도·대차 갱신 확인 · 공매도 ${refreshed.coverage.short.length} · 대차 ${refreshed.coverage.lending?.length ?? 0} · ${refreshed === savedForRefresh ? "점수 입력 변화 없음" : "점수 재계산"}`);
      if (refreshed !== savedForRefresh) await store(refreshed);
    } else if (!positioningOnly || refreshDate === reviewedCloseSession(now, 0)) {
      const savedPrices = new Map(observed.map(day => [day.date, day.prices]));
      const board = await loadChangeBoard(now, savedPrices);
      const day = captureScoreDay(board);
      if (day) {
        console.log(`${day.date} KRX 15:30 · ${Object.keys(day.prices).length}/${board.universe} 종목 종가 비교 · 거래대금 ${day.coverage.activity?.length ?? 0} · 공매도 ${day.coverage.short.length} · 대차 ${day.coverage.lending?.length ?? 0}`);
        const saved = publication.sessions.find(row => row.date === day.date);
        if (preferScoreDay(day, saved)) await store(retainTrendCoverage(day, saved));
      }
    }
  }
  const savedDates = await saveRecommendationHistory(scoreDaysAsOf(publication.sessions, now), now);
  if (savedDates.length) console.log(`매수·매도 순위 저장 · ${savedDates.join(", ")}`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
