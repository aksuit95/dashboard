import { readFile } from "node:fs/promises";
import { CALENDAR_YEAR, KR_UNCONFIRMED, krxCloseTime } from "@/config/market-calendar";
import { localDate } from "@/lib/market/market-hours";
import { marketLiveTradingWindow } from "@/lib/market/market-live-session";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { readLiquidityPublication } from "@/lib/sources/market-liquidity-publication";
import { fetchNaverCashIndex } from "@/lib/sources/naver-cash-index";
import type { ChangeBoard } from "./board";
import { codePattern, percent, positive } from "./rank";
import { rankRecommendations, recommendationLimit, type Recommendation } from "./recommendations";
import { confirmWatch, type Confirmation } from "./watchlist";

export const watchlistPath = "data/stock-changes/watchlist.json";
export type Watchlist = {
  basis: string;
  session: string;
  capturedAt: string;
  rows: Recommendation[];
  review?: Record<string, Confirmation>;
};
export type WatchlistPublication = { version: 1; sessions: Watchlist[] };

export function watchlistSession(now: Date) {
  const session = localDate(now.getTime());
  const window = marketLiveTradingWindow(session);
  if (!window || +session.slice(0, 4) !== CALENDAR_YEAR || KR_UNCONFIRMED[session] || krxCloseTime(session) !== "15:30" ||
      now.getTime() >= window.openAt) return null;
  try {
    const basis = reviewedCloseSession(now, 0);
    return krxCloseTime(basis) === "15:30" ? { basis, session } : null;
  } catch { return null; }
}

export async function readWatchlists(): Promise<WatchlistPublication> {
  try {
    const document = JSON.parse(await readFile(watchlistPath, "utf8")) as WatchlistPublication;
    if (document.version !== 1 || !Array.isArray(document.sessions)) throw new Error("장전 목록 저장본 오류");
    for (const row of document.sessions) {
      const capture = new Date(row.capturedAt);
      const session = Number.isFinite(capture.getTime()) ? watchlistSession(capture) : null;
      if (session?.basis !== row.basis || session?.session !== row.session || !Array.isArray(row.rows) ||
          row.rows.length > recommendationLimit || row.rows.some(entry => entry.side !== "buy" ||
            !codePattern.test(entry.stock.code) || !positive(entry.stock.close))) throw new Error("장전 목록 기준 검증 실패");
    }
    return document;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, sessions: [] };
    throw error;
  }
}

export function captureWatchlist(board: ChangeBoard, now: Date, ranked = rankRecommendations(board.rows, board.date)) {
  const session = watchlistSession(now);
  if (!session || session.basis !== board.date || !board.verified || board.error) return null;
  return { ...session, capturedAt: now.toISOString(), rows: ranked.buy.slice(0, recommendationLimit) } satisfies Watchlist;
}

export async function reviewWatchlist(watch: Watchlist, board: ChangeBoard) {
  if (board.date !== watch.session || board.previous !== watch.basis || !watch.rows.length) return watch;
  const published = await readLiquidityPublication().catch(() => null);
  const markets = [...new Set(watch.rows.map(({ stock }) => stock.market))];
  const indexes = new Map(await Promise.all(markets.map(async market => {
    const saved = published?.[market].value;
    let previous = saved?.find(row => row.date === watch.basis)?.close;
    let close = saved?.find(row => row.date === watch.session)?.close;
    if (!positive(previous) || !positive(close)) {
      const rows = await fetchNaverCashIndex(market, watch.basis, watch.session, (url, options) =>
        fetch(url, { ...options, signal: AbortSignal.timeout(3500) })).catch(() => []);
      previous = rows.find(row => row.date === watch.basis)?.close;
      close = rows.find(row => row.date === watch.session)?.close;
    }
    return [market, positive(previous) && positive(close) ? percent(close, previous) : null] as const;
  })));
  const review = { ...watch.review };
  for (const { stock } of watch.rows) {
    if (review[stock.code] && review[stock.code].state !== "missing") continue;
    review[stock.code] = confirmWatch(stock.close!, board.closes.get(stock.code), indexes.get(stock.market) ?? null);
  }
  return { ...watch, review };
}

export async function loadWatchlistView(board: ChangeBoard, ranked: ReturnType<typeof rankRecommendations>) {
  const now = new Date(board.generatedAt);
  const premarket = watchlistSession(now);
  const saved = await readWatchlists().catch(() => null);
  const snapshots = saved?.sessions.filter(row => Date.parse(row.capturedAt) <= now.getTime()) ?? [];
  const current = premarket ? snapshots.find(row => row.session === premarket.session) : snapshots.find(row => row.session > (board.date ?? ""));
  const pending = current ?? (premarket ? captureWatchlist(board, now, ranked) : null);
  const recent = snapshots.filter(row => row.session <= (board.date ?? "")).at(-1);
  const reviewed = recent && (recent.session !== board.date || recent.rows.every(row => recent.review?.[row.stock.code]?.state !== undefined &&
    recent.review?.[row.stock.code]?.state !== "missing")) ? recent : recent ? await reviewWatchlist(recent, board) : null;
  return { pending, reviewed, published: Boolean(current) };
}
