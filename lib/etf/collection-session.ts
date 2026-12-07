import { etfCollectionTime } from "@/config/etf-collection";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { previousSession } from "./holdings";

export function etfCollectionRound(now: Date) {
  const seoul = new Date(now.getTime() + 9 * 3_600_000);
  const today = seoul.toISOString().slice(0, 10);
  const scheduledAt = seoul.setUTCHours(etfCollectionTime.hour, etfCollectionTime.minute, 0, 0) - 9 * 3_600_000;
  const collectionDay = now.getTime() >= scheduledAt
    ? reviewedCloseSession(new Date(`${today}T23:00:00+09:00`))
    : previousSession(today);
  return { expected: previousSession(collectionDay), dueToday: collectionDay === today };
}
