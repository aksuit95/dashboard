import { MARKET_LIVE_POLL_MS, MARKET_LIVE_STALE_MS, marketLiveChange, type MarketLiveResponse } from "./market-live";
import { marketLiveTradingWindow } from "./market-live-session";

const minute = 60_000;
const referenceTolerance = 3 * MARKET_LIVE_POLL_MS;
const historyDuration = 20 * minute + referenceTolerance + MARKET_LIVE_STALE_MS;
const historyKey = "market-live-surge:krx-regular:v1";
export const MARKET_LIVE_SURGE_PCT = 1;
export const MARKET_LIVE_SURGE_TURNOVER_MULTIPLE = 2;

type SectorStock = MarketLiveResponse["sectorStocks"][number];
type Point = { time: number; price: number; turnover: number | null };
export type MarketLiveSurgeHistory = {
  date: string | null;
  collectedAt: number;
  stocks: Map<string, { points: Point[]; detectedAt: number | null }>;
};
export type MarketLiveSurgeRow = Omit<SectorStock, "price" | "asOf"> & {
  price: number;
  asOf: string;
  change5m: number;
  change1m: number | null;
  changeFromOpen: number | null;
  turnover5m: number | null;
  turnoverMultiple: number | null;
  detectedAt: string;
};
export type MarketLiveSurge = {
  rows: MarketLiveSurgeRow[];
  compared: Record<SectorStock["market"], number>;
};

export function readMarketLiveSurgeHistory(): MarketLiveSurgeHistory {
  const empty: MarketLiveSurgeHistory = { date: null, collectedAt: 0, stocks: new Map() };
  try {
    const saved = sessionStorage.getItem(historyKey);
    if (!saved) return empty;
    const data: unknown = JSON.parse(saved);
    if (!Array.isArray(data)) return empty;
    const [date, collectedAt, stocks] = data;
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isSafeInteger(collectedAt) || !Array.isArray(stocks)) return empty;
    const session = marketLiveTradingWindow(date);
    if (!session || collectedAt < session.openAt || collectedAt >= session.auctionAt) return empty;
    const earliest = Math.max(session.openAt, collectedAt - historyDuration);
    const history: MarketLiveSurgeHistory = { date, collectedAt, stocks: new Map() };
    for (const entry of stocks) {
      if (!Array.isArray(entry)) continue;
      const [code, detectedAt, savedPoints] = entry;
      if (typeof code !== "string" || !/^[0-9A-Z]{6}$/.test(code) || !Array.isArray(savedPoints)) continue;
      const points: Point[] = [];
      for (const savedPoint of savedPoints) {
        if (!Array.isArray(savedPoint)) continue;
        const [time, price, turnover] = savedPoint;
        if (!Number.isSafeInteger(time) || time < earliest || time > collectedAt ||
            time <= (points.at(-1)?.time ?? 0) || !Number.isFinite(price) || price <= 0 ||
            (turnover !== null && (!Number.isFinite(turnover) || turnover < 0))) continue;
        points.push({ time, price, turnover });
      }
      const latest = points.at(-1);
      if (!latest) continue;
      history.stocks.set(code, {
        points,
        detectedAt: Number.isSafeInteger(detectedAt) && detectedAt >= session.openAt && detectedAt <= latest.time ? detectedAt : null,
      });
    }
    return history;
  } catch {
    return empty;
  }
}

export function saveMarketLiveSurgeHistory(history: MarketLiveSurgeHistory) {
  try {
    if (!history.stocks.size) {
      sessionStorage.removeItem(historyKey);
      return;
    }
    const stocks = Array.from(history.stocks, ([code, { points, detectedAt }]) => [
      code, detectedAt, points.map(({ time, price, turnover }) => [time, price, turnover]),
    ]);
    sessionStorage.setItem(historyKey, JSON.stringify([history.date, history.collectedAt, stocks]));
  } catch {
    // In-memory history still works when browser storage is unavailable.
  }
}

function referencePoint(points: Point[], target: number) {
  return points.findLast(point => point.time <= target && point.time >= target - referenceTolerance);
}

function turnoverBetween(points: Point[], from: Point, to: Point): number | null {
  if (from.turnover === null || to.turnover === null) return null;
  let previous = from.turnover;
  for (const point of points) {
    if (point.time <= from.time || point.time > to.time || point.turnover === null) continue;
    if (point.turnover < previous) return null;
    previous = point.turnover;
  }
  return to.turnover - from.turnover;
}

export function updateMarketLiveSurge(
  history: MarketLiveSurgeHistory,
  board: Pick<MarketLiveResponse, "date" | "state" | "collectedAt" | "sectorStocks">,
): MarketLiveSurge | null {
  if (history.date !== board.date || board.state !== "open") {
    history.date = board.date;
    history.collectedAt = 0;
    history.stocks.clear();
  }
  const session = board.state === "open" ? marketLiveTradingWindow(board.date) : null;
  const collectedAt = Date.parse(board.collectedAt);
  if (!session || !Number.isFinite(collectedAt) || collectedAt < session.openAt || collectedAt >= session.auctionAt ||
      collectedAt < history.collectedAt) return null;
  history.collectedAt = collectedAt;

  const earliest = collectedAt - historyDuration;
  for (const [code, stock] of history.stocks) {
    stock.points = stock.points.filter(point => point.time >= earliest);
    if (!stock.points.length) history.stocks.delete(code);
  }

  const rows: MarketLiveSurgeRow[] = [];
  const compared = { KOSPI: 0, KOSDAQ: 0 };
  for (const stock of board.sectorStocks) {
    const { asOf, price } = stock;
    const time = asOf ? Date.parse(asOf) : NaN;
    if (!asOf || !Number.isFinite(time) || time < session.openAt || time > collectedAt ||
        collectedAt - time > MARKET_LIVE_STALE_MS || price == null || !Number.isFinite(price) || price <= 0) {
      continue;
    }

    const track = history.stocks.get(stock.code) ?? { points: [], detectedAt: null };
    const { points } = track;
    const last = points.at(-1);
    if (last && time < last.time) continue;
    if (!last || time > last.time) {
      const turnover = stock.turnover;
      points.push({ time, price, turnover: turnover != null && Number.isFinite(turnover) && turnover >= 0 ? turnover : null });
      history.stocks.set(stock.code, track);
    }
    const current = points.at(-1)!;
    const fiveMinutesAgo = referencePoint(points, time - 5 * minute);
    const change5m = marketLiveChange(current.price, fiveMinutesAgo?.price);
    if (fiveMinutesAgo) compared[stock.market]++;
    if (!fiveMinutesAgo || change5m == null || change5m < MARKET_LIVE_SURGE_PCT) {
      track.detectedAt = null;
      continue;
    }
    track.detectedAt ??= time;

    const turnover5m = turnoverBetween(points, fiveMinutesAgo, current);
    const twentyMinutesAgo = referencePoint(points, time - 20 * minute);
    const earlierTurnover = twentyMinutesAgo ? turnoverBetween(points, twentyMinutesAgo, fiveMinutesAgo) : null;
    // Use the actual durations since quotes can land a few seconds before each target.
    const turnoverMultiple = turnover5m != null && twentyMinutesAgo && earlierTurnover != null && earlierTurnover > 0
      ? turnover5m * (fiveMinutesAgo.time - twentyMinutesAgo.time) / (earlierTurnover * (time - fiveMinutesAgo.time))
      : null;
    rows.push({
      ...stock, price: current.price, asOf, change5m,
      change1m: marketLiveChange(current.price, referencePoint(points, time - minute)?.price),
      changeFromOpen: marketLiveChange(current.price, stock.openPrice),
      turnover5m, turnoverMultiple, detectedAt: new Date(track.detectedAt).toISOString(),
    });
  }
  rows.sort((a, b) => b.change5m - a.change5m || (b.turnover5m ?? 0) - (a.turnover5m ?? 0) || a.code.localeCompare(b.code));
  return { rows, compared };
}
