import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { loadChangeBoard } from "@/lib/stock-changes/board";
import { captureWatchlist, readWatchlists, reviewWatchlist, watchlistPath, watchlistSession } from "@/lib/stock-changes/publication";

async function main() {
  const now = new Date();
  const publication = await readWatchlists();
  const before = JSON.stringify(publication);
  const board = await loadChangeBoard(now);
  const previous = publication.sessions.find(row => row.session === board.date);
  if (previous && previous.rows.some(({ stock }) => !previous.review?.[stock.code] || previous.review[stock.code].state === "missing")) {
    publication.sessions[publication.sessions.indexOf(previous)] = await reviewWatchlist(previous, board);
  }
  const open = watchlistSession(now);
  if (open && !publication.sessions.some(row => row.session === open.session)) {
    const capture = captureWatchlist(board, new Date());
    if (!capture) throw new Error("개장 전 검증된 장전 관심종목을 저장하지 못했습니다.");
    publication.sessions.push(capture);
  }
  publication.sessions = publication.sessions.sort((a, b) => a.session.localeCompare(b.session)).slice(-30);
  if (JSON.stringify(publication) === before) return;
  await mkdir(dirname(watchlistPath), { recursive: true });
  const temporary = `${watchlistPath}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(publication) + "\n", { flag: "wx" });
    await rename(temporary, watchlistPath);
  } finally {
    await rm(temporary, { force: true });
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
