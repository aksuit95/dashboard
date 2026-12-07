import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { loadChangeBoard } from "@/lib/stock-changes/board";
import { captureScoreDay, preferScoreDay, readScorePublication, retainTrendCoverage, scorePath } from "@/lib/stock-changes/publication";

async function main() {
  const publication = await readScorePublication();
  const day = captureScoreDay(await loadChangeBoard());
  if (!day) return;
  const saved = publication.sessions.find(row => row.date === day.date);
  if (!preferScoreDay(day, saved)) return;
  publication.sessions = [...publication.sessions.filter(row => row.date !== day.date), retainTrendCoverage(day, saved)]
    .sort((a, b) => a.date.localeCompare(b.date)).slice(-10);
  await mkdir(dirname(scorePath), { recursive: true });
  const temporary = `${scorePath}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(publication) + "\n", { flag: "wx" });
    await rename(temporary, scorePath);
  } finally {
    await rm(temporary, { force: true });
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
