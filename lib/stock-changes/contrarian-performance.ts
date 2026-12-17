import { readContrarian, type ContrarianDay } from "./contrarian-history";
import { listRecommendationHistory, readRecommendationHistory } from "./recommendation-history";
import { readCandidatePerformance, saveCandidatePerformance, summarizeCandidatePerformance } from "./candidate-performance";

const directory = "data/stock-changes/history/contrarian";
export const contrarianPerformancePath = "data/stock-changes/history/contrarian-performance.json";

async function readDays() {
  const dates = (await listRecommendationHistory(directory)).filter(date => date >= "2026-11-01").sort();
  const days = (await Promise.all(dates.map(date => readContrarian(date)))).filter((day): day is ContrarianDay => day !== null);
  return Promise.all(days.map(async day => {
    const archive = await readRecommendationHistory(day.date).catch(() => null);
    const closes = new Map(archive?.recommendations.sell.map(row => [row.stock.code, row.stock.close]));
    return { date: day.date, rows: day.rows.map(row => ({ code: row.code, close: closes.get(row.code) })) };
  }));
}

export async function saveContrarianPerformance(now = new Date(), load?: Parameters<typeof saveCandidatePerformance>[3]) {
  return saveCandidatePerformance(contrarianPerformancePath, await readDays(), now, load);
}

export async function loadContrarianSummary() {
  const [days, publication] = await Promise.all([readDays(), readCandidatePerformance(contrarianPerformancePath)]);
  return summarizeCandidatePerformance(days, publication);
}
