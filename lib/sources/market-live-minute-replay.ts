import { krxCloseTime } from "@/config/market-calendar";
import { setTimeout as delay } from "node:timers/promises";
import { minerviniUniverseIds } from "@/config/minervini";
import {
  MARKET_LIVE_SECTOR_REFRESH_SECONDS, packMarketLiveReplayStocks, summarizeMarketLiveArchiveSectors,
  type MarketLiveArchiveFrame, type MarketLiveSectorResponse,
} from "@/lib/market/market-live-archive";
import { localDate } from "@/lib/market/market-hours";
import { calculateMarketLiveRadar } from "@/lib/market/market-live-rotation";
import type { MarketLiveMember, MarketLiveRotationStock } from "@/lib/market/market-live";
import { loadMarketLiveMembers, type resolveMarketLiveSession } from "./market-live";
import {
  fetchNaverKrxTradingHalts, fetchNaverStockMinuteChart, isRetryableNaverStockMinuteError, naverStockPreviousKrxClose, createStockMinuteParser,
} from "./naver-market-live";
import { readSectorPublication } from "./sector-publication";

type Session = ReturnType<typeof resolveMarketLiveSession> & { baselineDate: string };
type Track = { member: MarketLiveMember; close: number; prices: Map<number, number> };
type Replay = Pick<MarketLiveSectorResponse, "day" | "radar" | "coverage" | "tradingHalts" | "warning">;
const minute = 60_000;
const concurrency = 8;
const retryConcurrency = 4;
const requestSpacingMs = 12;
const refreshMs = MARKET_LIVE_SECTOR_REFRESH_SECONDS * 1000;
let cache: { key: string; until: number; value: Promise<Replay> } | undefined;

export async function loadMarketLiveTradingHalts(session: Session, now: number, members?: MarketLiveMember[]) {
  if (session.date !== localDate(now)) return undefined;
  const universe = members ?? (await loadMarketLiveMembers(session.date, readSectorPublication().catch(() => null))).members;
  const byCode = new Map(universe.map(member => [member.code, member]));
  const codes = await fetchNaverKrxTradingHalts([...byCode.keys()], { ...session, now });
  const stocks = codes.flatMap(code => {
    const member = byCode.get(code);
    return member ? [{ code, name: member.name, market: member.market }] : [];
  });
  return stocks.length ? { date: session.date, stocks } : undefined;
}

function buildMarketLiveMinuteReplay(
  session: Session,
  members: MarketLiveMember[],
  tracks: Track[],
  through: number,
  collectedAt: string,
  closing?: MarketLiveArchiveFrame,
): Replay {
  const totals = new Map<string, number>();
  for (const member of members) totals.set(member.sector, (totals.get(member.sector) ?? 0) + 1);
  const frames = new Map<number, MarketLiveArchiveFrame>();
  for (let at = session.openAt; at <= through && at < session.closeAt; at += minute) {
    const minuteAt = new Date(at).toISOString();
    const previousAt = at > session.openAt && at !== session.auctionAt
      ? at - minute : null;
    const previousStamp = previousAt !== null ? new Date(previousAt).toISOString() : null;
    const stocks: MarketLiveRotationStock[] = [];
    let hasPrint = false;
    for (const { member: { code, market, sector }, close, prices } of tracks) {
      const exact = prices.get(at);
      if (exact !== undefined) {
        hasPrint = true;
        stocks.push({ code, market, sector, close, price: exact, asOf: minuteAt });
      } else if (previousAt !== null && previousStamp !== null) {
        const prior = prices.get(previousAt);
        if (prior !== undefined) stocks.push({ code, market, sector, close, price: prior, asOf: previousStamp });
      }
    }
    if (hasPrint) frames.set(at, { minuteAt, collectedAt, stocks, sectors: summarizeMarketLiveArchiveSectors(totals, stocks, 0.5) });
  }
  if (closing) frames.set(session.closeAt, closing);
  const latest = closing ?? [...frames.values()].findLast(frame => frame.sectors.some(sector => sector.changePct !== null));
  if (!latest) return { day: null, radar: null };
  const { date, baselineDate, state } = session;
  const radar = calculateMarketLiveRadar(date, baselineDate, latest, state !== "closed", (from, through) => {
    const at = Math.floor(through / minute) * minute;
    return (at >= from ? frames.get(at) : undefined) ?? (at - minute >= from ? frames.get(at - minute) : undefined) ?? null;
  });
  const stockTape = packMarketLiveReplayStocks(session.openAt, frames.values(), new Map(members.map(member => [member.code, member.name])));
  return { day: { date, baselineDate, frames: [...frames.values()].map(({ stocks: _stocks, ...frame }) => frame), stockTape },
    radar: { ...radar, closeAt: closing?.minuteAt } };
}

async function collectReplay(session: Session, now: number, closing?: MarketLiveArchiveFrame): Promise<Replay> {
  const publication = readSectorPublication().catch(() => null);
  const [{ members, warnings }, saved] = await Promise.all([loadMarketLiveMembers(session.date, publication), publication]);
  if (!members.length) throw new Error("지수 구성종목 확인 실패");
  const officialCloses = new Map<string, number>();
  for (const universe of minerviniUniverseIds) {
    for (const row of saved?.snapshots[universe][session.baselineDate]?.rows ?? []) {
      if (row.price !== null) officialCloses.set(row.code, row.price);
    }
  }
  for (const stock of closing?.stocks ?? []) officialCloses.set(stock.code, stock.close);
  const signal = AbortSignal.timeout(25_000);
  const window = { ...session, now };
  const parseMinutes = createStockMinuteParser(window);
  const tracks: Track[] = [];
  const charted = new Set<MarketLiveMember>();
  const halts = loadMarketLiveTradingHalts(session, now, members).catch(() => undefined);
  let missingCloses = 0;
  let nextStart = performance.now();

  async function fetchTracks(batch: MarketLiveMember[], limit: number) {
    const retry: MarketLiveMember[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, batch.length) }, async () => {
      while (!signal.aborted && next < batch.length) {
        const member = batch[next++];
        const start = performance.now();
        // Spread requests even when connections respond fast enough to sustain a much larger burst.
        const wait = Math.max(0, nextStart - start);
        nextStart = start + wait + requestSpacingMs;
        if (wait > 0) await delay(wait, undefined, { signal }).catch(() => undefined);
        if (signal.aborted) return;
        try {
          const chart = await fetchNaverStockMinuteChart(member.code, window, signal);
          const prices = parseMinutes(chart);
          if (!prices.size) continue;
          charted.add(member);
          const close = officialCloses.get(member.code) ?? naverStockPreviousKrxClose(chart, session.baselineDate);
          if (close === null) missingCloses++;
          else tracks.push({ member, close, prices });
        } catch (error) {
          if (!signal.aborted && isRetryableNaverStockMinuteError(error)) retry.push(member);
        }
      }
    }));
    return retry;
  }

  const retry = await fetchTracks(members, concurrency);
  // Retry transient misses once, after the first wave has drained.
  await fetchTracks(retry, retryConcurrency);
  const tradingHalts = await halts;
  const haltedCodes = new Set(tradingHalts?.stocks.map(stock => stock.code));
  // Retain usable morning bars for a stock halted later in the session.
  const total = members.filter(member => charted.has(member) || !haltedCodes.has(member.code)).length;
  const detail = { coverage: { compared: tracks.length, total }, tradingHalts };
  const replayWarnings = [...warnings];
  const missingCharts = total - charted.size;
  if (missingCharts) replayWarnings.push(`KRX 장중 분봉 미확인 ${missingCharts}/${total}종목`);
  if (missingCloses) replayWarnings.push(`KRX ${krxCloseTime(session.baselineDate)} 비교 종가 미확인 ${missingCloses}/${total}종목`);
  const warning = replayWarnings.join(" · ") || undefined;
  if (!closing && tracks.length < total / 2) return { day: null, radar: null, ...detail, warning };
  // Restore membership order so concurrent response timing cannot affect the aggregates.
  tracks.sort((a, b) => a.member.code.localeCompare(b.member.code));
  const result = buildMarketLiveMinuteReplay(session, members, tracks, now, new Date().toISOString(), closing);
  return { ...result, ...detail, warning: warning ?? (result.day || total === 0 ? undefined : "당일 KRX 분봉을 충분히 확인하지 못했습니다.") };
}

export function loadMarketLiveMinuteReplay(session: Session, now: number, closing?: MarketLiveArchiveFrame) {
  const key = `${session.date}:${session.baselineDate}:${closing ? `closed:${closing.stocks.length}` : "live"}`;
  if (!cache || cache.key !== key || cache.until <= now) {
    const entry = {
      key,
      until: now + refreshMs,
      value: collectReplay(session, now, closing).then(result => {
        if (closing && result.radar?.closeAt && Object.keys(result.radar.windows).length === 3 && now >= session.closeAt + 15 * minute) {
          entry.until = now + 60 * minute;
        }
        return result;
      }).catch((): Replay => ({
        day: null, radar: null, warning: "당일 KRX 분봉을 충분히 확인하지 못했습니다.",
      })),
    };
    cache = entry;
  }
  return cache;
}
