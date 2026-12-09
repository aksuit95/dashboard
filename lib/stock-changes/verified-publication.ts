import { mkdir, open, readFile, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { hasKrxCalendar, krxCloseAt, krxCloseTime } from "@/config/market-calendar";
import type { RecommendationHistory } from "./recommendation-history";
import { codePattern } from "./rank";
import { recommendationLimit, type RecommendationPeriod, type RecommendationSide } from "./recommendations";

export const verifiedPublicationDirectory = "data/stock-changes/verified-publications";

type PublishedCandidate = { rank: number; code: string; name: string; market: "KOSPI" | "KOSDAQ" | null };

export type VerifiedPublication = {
  version: 1;
  period: RecommendationPeriod;
  date: string;
  publishedAt: string;
  commit: string;
  recommendations: Record<RecommendationSide, PublishedCandidate[]>;
};

const sides = ["buy", "sell"] as const;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const commitPattern = /^[0-9a-f]{40}$/;
const isoInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const productionTarget = /^https:\/\/vercel\.com\/aksuit95\/dashboard\/[A-Za-z0-9]+$/;

function timestamp(value: unknown) {
  return typeof value === "string" && isoInstant.test(value) ? Date.parse(value) : NaN;
}

function validDate(value: unknown): value is string {
  return typeof value === "string" && datePattern.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}

type CommitStatus = {
  state?: string;
  context?: string;
  description?: string;
  target_url?: string;
  created_at?: string;
  creator?: { id?: number };
};

export function verifiedVercelTimes(statuses: readonly unknown[]): string[] {
  return statuses.flatMap(value => {
    const status = value as CommitStatus | null;
    if (status?.state !== "success" || status.context !== "Vercel" || status.description !== "Deployment has completed" || status.creator?.id !== 35613825 ||
      typeof status.target_url !== "string" || !productionTarget.test(status.target_url)) return [];
    const time = timestamp(status.created_at);
    return Number.isFinite(time) ? [new Date(time).toISOString()] : [];
  }).sort();
}

export function hasRankedCandidates(recommendations: Record<RecommendationSide, readonly unknown[]>) {
  return recommendations.buy.length > 0 || recommendations.sell.length > 0;
}

export function publicationFromHistory(
  history: RecommendationHistory, period: RecommendationPeriod, commit: string, verifiedTimes: readonly string[],
): VerifiedPublication | null {
  if (history.verificationVersion !== 1 || history.reconstructed !== false || (history.period ?? "1") !== period ||
    !hasRankedCandidates(history.recommendations) || !validDate(history.date) || !hasKrxCalendar(history.date) ||
    krxCloseTime(history.date) !== "15:30" || !commitPattern.test(commit)) return null;
  const savedAt = timestamp(history.savedAt);
  if (!(savedAt >= krxCloseAt(history.date))) return null;
  const publishedAt = verifiedTimes.find(time => timestamp(time) >= savedAt);
  if (!publishedAt) return null;
  const freeze = (side: RecommendationSide): PublishedCandidate[] => history.recommendations[side].map(({ rank, stock }) => ({
    rank, code: stock.code, name: stock.name, market: stock.market === "KOSPI" || stock.market === "KOSDAQ" ? stock.market : null,
  }));
  return { version: 1, period, date: history.date, publishedAt, commit, recommendations: { buy: freeze("buy"), sell: freeze("sell") } };
}

function validCandidates(rows: unknown): rows is PublishedCandidate[] {
  return Array.isArray(rows) && rows.length <= recommendationLimit &&
    rows.every((row, i) => row && row.rank === i + 1 && typeof row.name === "string" &&
      typeof row.code === "string" && codePattern.test(row.code) && ["KOSPI", "KOSDAQ", null].includes(row.market)) &&
    new Set(rows.map(row => row.code)).size === rows.length;
}

function validatePublication(value: unknown, period: RecommendationPeriod, date: string): VerifiedPublication {
  const record = value as VerifiedPublication | null;
  if (!record || record.version !== 1 || record.period !== period || record.date !== date || !validDate(date) ||
    !commitPattern.test(record.commit) || !(timestamp(record.publishedAt) >= krxCloseAt(date)) ||
    !sides.every(side => validCandidates(record.recommendations?.[side]))) throw new Error(`최초 공개 순위 형식 오류 · ${period}/${date}`);
  return record;
}

async function readVerifiedPublication(file: string, period: RecommendationPeriod, date: string) {
  return validatePublication(JSON.parse(await readFile(file, "utf8")), period, date);
}

export async function listVerifiedPublications(period: RecommendationPeriod, root = process.cwd()): Promise<VerifiedPublication[]> {
  const directory = join(root, verifiedPublicationDirectory, period);
  const files = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const records = await Promise.all(files.flatMap(file => {
    const date = file.isFile() && /^(\d{4}-\d{2}-\d{2})(?:\.qualified)?\.json$/.exec(file.name)?.[1];
    return date ? [readVerifiedPublication(join(directory, file.name), period, date)] : [];
  }));
  const ranked = records.filter(record => hasRankedCandidates(record.recommendations))
    .sort((a, b) => b.date.localeCompare(a.date) || timestamp(a.publishedAt) - timestamp(b.publishedAt));
  return ranked.filter((record, index) => record.date !== ranked[index - 1]?.date);
}

async function writeFirstPublication(target: string, record: VerifiedPublication): Promise<boolean> {
  // This file is only published once the private checkout has a complete commit.
  const handle = await open(target, "wx").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") return null;
    throw error;
  });
  if (!handle) return false;
  try {
    await handle.writeFile(JSON.stringify(record) + "\n", "utf8");
    await handle.close();
    return true;
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(target).catch(() => undefined);
    throw error;
  }
}

export async function saveVerifiedPublication(record: VerifiedPublication, root = process.cwd()): Promise<boolean> {
  if (record.period !== "1" && record.period !== "5") throw new Error("검증 순위 기간 미확인");
  validatePublication(record, record.period, record.date);
  if (!hasRankedCandidates(record.recommendations)) return false;
  const directory = join(root, verifiedPublicationDirectory, record.period);
  await mkdir(directory, { recursive: true });
  const target = join(directory, `${record.date}.json`);
  if (await writeFirstPublication(target, record)) return true;
  const existing = await readVerifiedPublication(target, record.period, record.date);
  if (hasRankedCandidates(existing.recommendations)) return false;
  // Preserve an older empty observation while reserving one file for the first ranked publication.
  return writeFirstPublication(join(directory, `${record.date}.qualified.json`), record);
}
