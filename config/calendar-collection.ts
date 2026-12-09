export const calendarCollectionTime = { hour: 2, minute: 30 } as const;
const kstOffsetMs = 9 * 3_600_000;

const calendarFeeds = ["show", "ism", "dart", "krRate", "krCpi", "krJobs", "krIndustry", "krGdp", "krExports", "krConsensus", "usEarnings"];
type FeedStatus = { updatedAt: string | null; error: string | null };

export function calendarCollectionRound(now: number) {
  const seoul = new Date(now + kstOffsetMs);
  const round = seoul.setUTCHours(calendarCollectionTime.hour, calendarCollectionTime.minute, 0, 0) - kstOffsetMs;
  return round > now ? round - 86_400_000 : round;
}

export function calendarCurrent(feeds: Record<string, FeedStatus | undefined>, round: number, now: number) {
  return calendarFeeds.every(key => {
    const feed = feeds[key];
    const updated = Date.parse(feed?.updatedAt ?? "");
    return feed?.error === null && updated >= round && updated <= now;
  });
}
