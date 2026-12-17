import { readFiveContrarian } from "./five-contrarian";
import { recommendationHistoryDirectory, fiveSessionHistoryDirectory, listRecommendationHistory, readRecommendationHistory, type RecommendationHistory } from "./recommendation-history";
import { readCandidatePerformance, saveCandidatePerformance, summarizeCandidatePerformance } from "./candidate-performance";
import type { RecommendationSide, RecommendationPeriod } from "./recommendations";

const paths = {
  "1": "data/stock-changes/history/daily-performance.json",
  "5": "data/stock-changes/history/five-session-performance.json",
};

async function readRankings(period: RecommendationPeriod) {
  const directory = period === "5" ? fiveSessionHistoryDirectory : recommendationHistoryDirectory;
  const dates = (await listRecommendationHistory(directory)).sort();
  return (await Promise.all(dates.map(date => readRecommendationHistory(date, directory))))
    .filter((day): day is RecommendationHistory => day !== null);
}

function sideDays(days: RecommendationHistory[], side: RecommendationSide) {
  return days.map(day => ({ date: day.date, rows: day.recommendations[side].map(row => row.stock) }));
}

export async function saveRankingPerformance(period: RecommendationPeriod, now = new Date(),
  load?: Parameters<typeof saveCandidatePerformance>[3]) {
  const days = await readRankings(period);
  return saveCandidatePerformance(paths[period], days.map(day => ({
    date: day.date,
    rows: [...new Map([...day.recommendations.buy, ...day.recommendations.sell]
      .map(row => [row.stock.code, row.stock])).values()],
  })), now, load);
}

export async function loadRankingSummary(period: RecommendationPeriod) {
  const [days, publication] = await Promise.all([readRankings(period), readCandidatePerformance(paths[period])]);
  const buy = summarizeCandidatePerformance(sideDays(days, "buy"), publication, "buy");
  const sell = summarizeCandidatePerformance(sideDays(days, "sell"), publication, "sell");
  if (!buy || !sell) return null;
  const weekly = period === "5" ? await readFiveContrarian() : {};
  const covered = days.filter(day => weekly[day.date]?.buy.capturedAt === day.capturedAt);
  function contrarian(side: RecommendationSide) {
    const cohorts = covered.map(day => {
      const candidates = day.recommendations[side === "buy" ? "sell" : "buy"];
      const { rows } = weekly[day.date][side];
      return { date: day.date, rows: candidates.filter(row => rows.some(pick => pick.code === row.stock.code)).map(row => row.stock) };
    });
    return summarizeCandidatePerformance(cohorts, publication, side);
  }
  return {
    weeklyBuy: contrarian("buy"), weeklySell: contrarian("sell"),
    buy, sell, days: days.length,
    reconstructed: days.filter(day => day.reconstructed).length,
  };
}
