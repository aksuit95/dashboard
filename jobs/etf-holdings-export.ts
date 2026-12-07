import { loadEnv } from "@/lib/env";
import { etfCollectionRound } from "@/lib/etf/collection-session";
import { collectEtf } from "@/lib/etf/publication";

loadEnv();

async function run() {
  const now = new Date();
  const round = process.env.ETF_SCHEDULED_COLLECTION === "1" ? etfCollectionRound(now) : null;
  if (round && !round.dueToday) {
    console.log("오늘 예정된 ETF 수집 회차가 없습니다.");
    return;
  }
  const publication = await collectEtf(now, round?.expected);
  console.log(`ETF 수집 완료: ${publication.lastAttempt?.expected}`);
}

run().catch(error => {
  console.error(error instanceof Error ? error.message : "ETF 수집 실패");
  process.exitCode = 1;
});
