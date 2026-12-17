import { readContrarian, type ContrarianDay } from "./contrarian-history";
import { listRecommendationHistory } from "./recommendation-history";
import { readCandidatePerformance, saveCandidatePerformance, summarizeCandidatePerformance } from "./candidate-performance";

const directory = "data/stock-changes/history/contrarian";
export const contrarianPerformancePath = "data/stock-changes/history/contrarian-performance.json";

async function readDays() {
  const dates = (await listRecommendationHistory(directory)).filter(date => date >= "2026-11-01").sort();
  return (await Promise.all(dates.map(date => readContrarian(date)))).filter((day): day is ContrarianDay => day !== null);
}

export async function saveContrarianPerformance(now = new Date(), load?: Parameters<typeof saveCandidatePerformance>[3]) {
  return saveCandidatePerformance(contrarianPerformancePath, await readDays(), now, load);
}

export async function loadContrarianSummary() {
  const [days, publication] = await Promise.all([readDays(), readCandidatePerformance(contrarianPerformancePath)]);
  return summarizeCandidatePerformance(days, publication);
}
