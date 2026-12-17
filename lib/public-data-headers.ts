import { krxCloseAt, krxCloseReadyAt } from "@/config/market-calendar";
import { localDate } from "@/lib/market/market-hours";
import { marketLiveTradingWindow } from "@/lib/market/market-live-session";

export const noStore = { "Cache-Control": "no-store" };

// Only public GET responses. Keep browser revalidation and local file refreshes intact.
export function publicDataHeaders(seconds: number, started = Date.now()): Record<string, string> {
  if (process.env.VERCEL !== "1" || seconds <= 0) return noStore;
  const date = localDate(started);
  const session = marketLiveTradingWindow(date);
  const boundaries = [
    session?.openAt, session?.auctionAt, krxCloseAt(date), krxCloseReadyAt(date),
    Date.parse(date + "T00:00:00+09:00") + 86_400_000,
  ];
  let expires = started + seconds * 1000;
  for (const boundary of boundaries) {
    if (boundary && boundary > started) expires = Math.min(expires, boundary);
  }
  const ttl = Math.floor((expires - Date.now()) / 1000);
  if (ttl < 1) return noStore;
  return {
    "Cache-Control": "public, max-age=0, must-revalidate",
    "Vercel-CDN-Cache-Control": `public, s-maxage=${ttl}`,
  };
}
