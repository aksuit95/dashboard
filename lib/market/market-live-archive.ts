import { marketLiveChange, type MarketLiveBoardData, type MarketLiveMember, type MarketLiveRadar, type MarketLiveRotationStock, type MarketLiveSector, type MarketLiveSectorStock } from "./market-live";

export const MARKET_LIVE_SECTOR_REFRESH_SECONDS = 180;

export type MarketLiveArchiveFrame = {
  collectedAt: string;
  minuteAt?: string;
  sectors: MarketLiveSector[];
  stocks: MarketLiveRotationStock[];
};

export function marketLiveFrameTime(frame: Pick<MarketLiveArchiveFrame, "collectedAt" | "minuteAt">) {
  return frame.minuteAt ?? frame.collectedAt;
}

type ReplayStock = Pick<MarketLiveRotationStock, "code" | "market" | "sector" | "close"> & {
  name?: string;
  prices: (number | null)[];
  correctedCloses?: Record<number, number>;
};
type ReplayStockTape = { openAt: number; stocks: ReplayStock[] };
const minuteMs = 60_000;

export function packMarketLiveReplayStocks(
  openAt: number,
  frames: Iterable<MarketLiveArchiveFrame>,
  names: ReadonlyMap<string, string>,
  previous?: ReplayStockTape,
): ReplayStockTape {
  const stocks = new Map<string, ReplayStock>();
  if (previous?.openAt === openAt) {
    for (const row of previous.stocks) stocks.set(`${row.market}:${row.code}:${row.sector}`, { ...row, prices: [...row.prices] });
  }
  // Most minute samples repeat the same identity. Only construct a composite
  // key on the first occurrence or when a code changes market or sector.
  const lastByCode = new Map<string, ReplayStock>();
  for (const frame of frames) {
    const slot = Math.floor((Date.parse(marketLiveFrameTime(frame)) - openAt) / minuteMs);
    if (!Number.isInteger(slot) || slot < 0) continue;
    for (const { code, market, sector, price, close } of frame.stocks) {
      let row = lastByCode.get(code);
      if (!row || row.market !== market || row.sector !== sector) {
        const key = `${market}:${code}:${sector}`;
        row = stocks.get(key) ?? { code, market, sector, close, name: names.get(code), prices: [] };
        stocks.set(key, row);
        lastByCode.set(code, row);
      }
      row.prices[slot] = price;
      if (close !== row.close) row.correctedCloses = { ...row.correctedCloses, [slot]: close };
    }
  }
  return { openAt, stocks: [...stocks.values()] };
}

export function marketLiveReplaySectorStocks(tape: ReplayStockTape, time: number, sector: string): MarketLiveSectorStock[] {
  const slot = Math.floor((time - tape.openAt) / minuteMs);
  return tape.stocks.filter(row => row.sector === sector).map(row => {
    const price = row.prices[slot] ?? null;
    return {
      code: row.code, name: row.name ?? row.code, market: row.market, price,
      changePct: marketLiveChange(price, row.correctedCloses?.[slot] ?? row.close), asOf: null,
    };
  });
}

type MinuteLeader = { time: number; name: string | undefined };
type HourlyLead = { name: string; minutes: number; firstAt: number; lastAt: number };
export type MarketLiveHourlyLeader = { start: number; end: number; observed: number; lead: HourlyLead | null };

export function summarizeMarketLiveHourlyLeaders(minutes: readonly MinuteLeader[], openAt: number, closeAt: number): MarketLiveHourlyLeader[] {
  const hour = 60 * 60_000;
  const latest = minutes.at(-1)?.time ?? openAt - 1;
  const lastMinute = Math.min(closeAt - 1, latest);
  const count = lastMinute < openAt ? 0 : Math.floor((lastMinute - openAt) / hour) + 1;
  const hours = Array.from({ length: count }, (_, index) => {
    const start = openAt + index * hour;
    return { start, end: Math.min(start + hour, closeAt), observed: 0, leaders: new Map<string, HourlyLead>() };
  });
  for (const { time, name } of minutes) {
    // The closing snapshot remains in the replay, but adds no minute to the session.
    if (!name || time < openAt || time >= closeAt) continue;
    const period = hours[Math.floor((time - openAt) / hour)];
    const lead = period.leaders.get(name) ?? { name, minutes: 0, firstAt: time, lastAt: time };
    lead.minutes++;
    lead.lastAt = time;
    period.leaders.set(name, lead);
    period.observed++;
  }
  return hours.map(({ leaders, ...period }) => ({
    ...period, lead: [...leaders.values()].sort((a, b) => b.minutes - a.minutes || b.lastAt - a.lastAt)[0] ?? null,
  }));
}

export function summarizeMarketLiveArchiveSectors(
  totals: ReadonlyMap<string, number>,
  stocks: MarketLiveRotationStock[],
  minimumCoverage = 0,
): MarketLiveSector[] {
  const groups = new Map<string, { count: number; up: number; change: number; oldest: number }>();
  const quoteTimes = new Map<string, number>();
  for (const stock of stocks) {
    const change = marketLiveChange(stock.price, stock.close);
    if (change === null) continue;
    let quoted = quoteTimes.get(stock.asOf);
    if (quoted === undefined) {
      quoted = Date.parse(stock.asOf);
      quoteTimes.set(stock.asOf, quoted);
    }
    const group = groups.get(stock.sector) ?? { count: 0, up: 0, change: 0, oldest: quoted };
    group.count++;
    group.up += Number(change > 0);
    group.change += change;
    group.oldest = Math.min(group.oldest, quoted);
    if (group.count === 1) groups.set(stock.sector, group);
  }
  return [...totals].map(([name, total]) => {
    const group = groups.get(name);
    return {
      name, total, changePct: group && group.count >= total * minimumCoverage ? group.change / group.count : null,
      up: group?.up ?? 0, compared: group?.count ?? 0, asOf: group ? new Date(group.oldest).toISOString() : null,
    };
  });
}

export type MarketLiveArchiveDay = {
  date: string;
  baselineDate: string;
  frames: MarketLiveArchiveFrame[];
};

export type MarketLiveArchiveResponse = {
  dates: string[];
  day: Omit<MarketLiveArchiveDay, "frames"> & {
    frames: Omit<MarketLiveArchiveFrame, "stocks">[];
    stockTape?: ReplayStockTape;
    sectorCapitalization?: { asOf: string; totals: Record<string, number> };
  } | null;
};

export function marketLiveClosingFrame(
  board: MarketLiveBoardData,
  session: { date: string; baselineDate: string; closeAt: number },
): MarketLiveArchiveFrame | null {
  if (board.state !== "closed" || board.date !== session.date || board.baselineDate !== session.baselineDate ||
      !board.rotationStocks.length || board.rotationStocks.some(stock => Date.parse(stock.asOf) !== session.closeAt)) return null;
  return {
    collectedAt: board.collectedAt,
    minuteAt: new Date(session.closeAt).toISOString(),
    sectors: board.sectors,
    stocks: board.rotationStocks,
  };
}

export function appendMarketLiveClosingFrame(
  day: NonNullable<MarketLiveArchiveResponse["day"]>,
  closing: MarketLiveArchiveFrame,
  openAt: number,
  names: ReadonlyMap<string, string>,
): NonNullable<MarketLiveArchiveResponse["day"]> {
  const { stocks: _stocks, ...frame } = closing;
  const closeAt = Date.parse(marketLiveFrameTime(frame));
  return {
    ...day,
    frames: [...day.frames.filter(point => Date.parse(marketLiveFrameTime(point)) < closeAt), frame],
    stockTape: packMarketLiveReplayStocks(openAt, [closing], names, day.stockTape),
  };
}

export type MarketLiveSectorResponse = MarketLiveArchiveResponse & {
  radar: MarketLiveRadar | null;
  coverage?: { compared: number; total: number };
  tradingHalts?: { date: string; stocks: Pick<MarketLiveMember, "code" | "name" | "market">[] };
  warning?: string;
};
