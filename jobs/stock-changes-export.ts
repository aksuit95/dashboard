import { atomicJson } from "@/lib/atomic-json";
import { loadChangeBoard } from "@/lib/stock-changes/board";
import { captureScoreDay, preferScoreDay, readScorePublication, retainTrendCoverage, scoreDaysAsOf, scorePath } from "@/lib/stock-changes/publication";
import { saveRecommendationHistory } from "@/lib/stock-changes/recommendation-history";

async function main() {
  const publication = await readScorePublication();
  const now = new Date();
  if (!process.argv.includes("--history-only")) {
    const savedPrices = new Map(publication.sessions.filter(day => Date.parse(day.capturedAt) <= now.getTime())
      .map(day => [day.date, day.prices]));
    const board = await loadChangeBoard(now, savedPrices);
    const day = captureScoreDay(board);
    if (day) {
      console.log(`${day.date} KRX 15:30 · ${Object.keys(day.prices).length}/${board.universe} 종목 종가 비교 · 거래대금 ${day.coverage.activity?.length ?? 0} · 공매도 ${day.coverage.short.length} · 대차 ${day.coverage.lending?.length ?? 0}`);
      const saved = publication.sessions.find(row => row.date === day.date);
      if (preferScoreDay(day, saved)) {
        publication.sessions = [...publication.sessions.filter(row => row.date !== day.date), retainTrendCoverage(day, saved)]
          .sort((a, b) => a.date.localeCompare(b.date)).slice(-10);
        await atomicJson(scorePath, publication);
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
