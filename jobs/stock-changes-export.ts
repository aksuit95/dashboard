import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { loadChangeBoard } from "@/lib/stock-changes/board";
import { captureScoreDay, preferScoreDay, readScorePublication, scorePath } from "@/lib/stock-changes/publication";

async function main() {
  const publication = await readScorePublication();
  const day = captureScoreDay(await loadChangeBoard());
  if (!day || !preferScoreDay(day, publication.sessions.find(saved => saved.date === day.date))) return;
  publication.sessions = [...publication.sessions.filter(saved => saved.date !== day.date), day]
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
