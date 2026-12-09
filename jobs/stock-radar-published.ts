import { execFileSync } from "node:child_process";
import { join } from "node:path";
import {
  fiveSessionHistoryDirectory, listRecommendationHistory, parseRecommendationHistory,
  readRecommendationHistory, recommendationHistoryDirectory, type RecommendationHistory,
} from "@/lib/stock-changes/recommendation-history";
import type { RecommendationPeriod } from "@/lib/stock-changes/recommendations";
import {
  hasRankedCandidates, listVerifiedPublications, publicationFromHistory, saveVerifiedPublication, verifiedVercelTimes,
} from "@/lib/stock-changes/verified-publication";

const repository = "aksuit95/dashboard";
const productionRef = "refs/remotes/origin/cursor/personal-dashboard-readme";
const periods = [
  { period: "1", directory: recommendationHistoryDirectory },
  { period: "5", directory: fiveSessionHistoryDirectory },
] as const;

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).trim();
const lines = (value: string) => value ? value.split(/\r?\n/) : [];

async function pendingArchives(period: RecommendationPeriod, directory: string) {
  const [dates, frozen] = await Promise.all([listRecommendationHistory(directory), listVerifiedPublications(period)]);
  const published = new Set(frozen.map(record => record.date));
  const pending = await Promise.all(dates.filter(date => !published.has(date)).map(async date => {
    const archive = await readRecommendationHistory(date, directory);
    return archive?.verificationVersion === 1 ? { period, date, file: join(directory, `${date}.json`).replaceAll("\\", "/") } : null;
  }));
  return pending.filter(record => record !== null);
}

async function commitPublicationTimes(sha: string, token: string) {
  const statuses: unknown[] = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${repository}/commits/${sha}/statuses?per_page=100&page=${page}`;
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`운영 배포 상태 조회 실패 · ${sha.slice(0, 8)} · HTTP ${response.status}`);
    const batch: unknown = await response.json();
    if (!Array.isArray(batch)) throw new Error("배포 확인 응답 형식 오류");
    statuses.push(...batch);
    if (batch.length < 100) return verifiedVercelTimes(statuses);
  }
}

type Archive = Awaited<ReturnType<typeof pendingArchives>>[number];

function archiveRevisions(archive: Archive, parentPositions: ReadonlyMap<string, number>) {
  const commits = lines(git("log", "--first-parent", "--reverse", "--format=%H", "HEAD", "--", archive.file));
  const revisions = new Map<string, RecommendationHistory>();
  for (const commit of commits) {
    if (!parentPositions.has(commit)) throw new Error("운영 브랜치 순위 이력 확인 실패");
    // A removed file is not part of the hosted archive at this commit.
    const object = git("ls-tree", commit, "--", archive.file);
    if (!object) continue;
    revisions.set(commit, parseRecommendationHistory(git("show", `${commit}:${archive.file}`), archive.date));
  }
  return { ...archive, revisions, commits };
}

async function main() {
  const pending = (await Promise.all(periods.map(({ period, directory }) => pendingArchives(period, directory)))).flat();
  if (process.argv.includes("--needs-history")) {
    console.log(pending.length ? "yes" : "no");
    return;
  }
  if (!pending.length) return;
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (process.env.GITHUB_REPOSITORY !== repository || !token) throw new Error("운영 저장소와 GitHub 조회 권한이 필요합니다.");
  if (git("rev-parse", "--is-shallow-repository") !== "false" || git("rev-parse", "HEAD") !== git("rev-parse", productionRef)) {
    throw new Error("운영 브랜치 전체 이력을 체크아웃해야 합니다.");
  }
  const parents = lines(git("rev-list", "--first-parent", "--reverse", "HEAD"));
  const parentPositions = new Map(parents.map((sha, i) => [sha, i]));
  const archives = pending.map(archive => archiveRevisions(archive, parentPositions));
  const checks = new Map<string, Promise<string[]>>();
  const publicationTimes = (sha: string) => {
    let check = checks.get(sha);
    if (!check) {
      check = commitPublicationTimes(sha, token);
      checks.set(sha, check);
    }
    return check;
  };

  // Evaluate the exact old object from each successfully deployed first-parent
  // commit, even when that commit merely carried an earlier rank revision.
  const records = await Promise.all(archives.map(async archive => {
    const first = archive.commits.find(sha => archive.revisions.get(sha)?.verificationVersion === 1);
    if (!first) throw new Error("최초 검증 대상 순위의 커밋 이력이 없습니다.");
    const changed = new Set(archive.commits);
    let snapshot: RecommendationHistory | undefined;
    let earliest: ReturnType<typeof publicationFromHistory> = null;
    for (const sha of parents.slice(parentPositions.get(first)!)) {
      if (changed.has(sha)) snapshot = archive.revisions.get(sha);
      if (!snapshot || snapshot.verificationVersion !== 1 || snapshot.reconstructed || !hasRankedCandidates(snapshot.recommendations) ||
        (earliest && Date.parse(snapshot.savedAt) >= Date.parse(earliest.publishedAt))) continue;
      const evidence = publicationFromHistory(snapshot, archive.period, sha, await publicationTimes(sha));
      if (evidence && (!earliest || evidence.publishedAt < earliest.publishedAt)) earliest = evidence;
    }
    return earliest;
  }));
  for (const record of records) {
    if (record && await saveVerifiedPublication(record)) console.log(`${record.period}/${record.date} 운영 공개 확인 · ${record.publishedAt} · ${record.commit.slice(0, 8)}`);
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
