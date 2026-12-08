import { localDate } from "@/lib/market/market-hours";
import { krxCloseReadyAt } from "@/config/market-calendar";
import { addDays, resolvePeriod } from "./briefing";

function afterCollectionStarts(date: string, now: Date) {
  return now.getTime() >= krxCloseReadyAt(date);
}

export function scheduledBriefings(now = new Date()) {
  const date = localDate(now.getTime());
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const monday = addDays(date, -((weekday + 6) % 7));
  const schedule: { type: "daily" | "weekly"; period: ReturnType<typeof resolvePeriod> }[] = [];
  try {
    const daily = resolvePeriod("daily", date, now);
    if (afterCollectionStarts(daily.end, now)) schedule.push({ type: "daily", period: daily });
    if (daily.end === date) {
      schedule.push({ type: "daily", period: resolvePeriod("daily", daily.base, now) });
    }
  } catch {
    // A session without a verified calendar cannot produce a daily report.
  }
  for (const start of [monday, addDays(monday, -7)]) {
    try {
      const period = resolvePeriod("weekly", start, now);
      if (afterCollectionStarts(period.end, now)) {
        schedule.push({ type: "weekly", period });
        break;
      }
    } catch {
      // This week may still be open or lack a verified trading calendar.
    }
  }
  return schedule;
}
