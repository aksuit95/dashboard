import { MARKET_LIVE_POLL_MS, type MarketLiveResponse } from "./market-live";
import { localDate } from "./market-hours";
import { marketLiveTradingWindow, resolveMarketLiveSession } from "./market-live-session";

// A response collected across a session change must be retried, never shared.
export function marketLiveRefreshDelay(
  board: Pick<MarketLiveResponse, "state" | "date">, now: number,
) {
  const session = resolveMarketLiveSession(now);
  if (session.state !== board.state || session.date !== board.date) return 0;
  if (session.state === "unconfirmed") return 0;
  if (session.state !== "closed") {
    const end = session.state === "open" ? session.auctionAt : session.closeAt;
    return Math.min(MARKET_LIVE_POLL_MS, end - now);
  }

  // Allow for late closing prints. After settlement only check for publication updates.
  const today = localDate(now);
  const open = marketLiveTradingWindow(today)?.openAt;
  const midnight = Date.parse(today + "T00:00:00+09:00") + 86_400_000;
  const delay = now - session.closeAt < 30 * 60_000 ? 60_000 : 15 * 60_000;
  return Math.min(delay, midnight - now, open && open > now ? open - now : Infinity);
}
