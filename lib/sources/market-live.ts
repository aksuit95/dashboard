import { isKrxCashIndexSource } from "@/lib/sources/naver-cash-index";
import { minerviniUniverseIds, minerviniUniverses } from "@/config/minervini";
import { classifySector } from "@/config/sectors";
import { latestDataTime } from "@/lib/format";
import { KR_CSAT_2026, krxCloseTime } from "@/config/market-calendar";
import { hasMarketLiveClosingBasis, marketLiveTradingWindow, resolveMarketLiveSession } from "@/lib/market/market-live-session";
import {
  MARKET_LIVE_POLL_MS, MARKET_LIVE_STALE_MS, krxCloseVerification, marketLiveChange, marketLiveIndexExtremes, marketLiveSymbols, summarizeMarketLiveStocks,
  type MarketLiveBoardData, type MarketLiveClosingSnapshot, type MarketLiveIndex, type MarketLiveMember, type MarketLiveQuote, type MarketLiveSymbol,
} from "@/lib/market/market-live";
import { requestKrxOpenApi } from "@/lib/sources/krx-openapi";
import { fetchIndexMembers } from "@/lib/sources/minervini";
import { fetchNaverLiveIndex, fetchNaverLiveStocks, fetchNaverRegularClosingStocks } from "@/lib/sources/naver-market-live";
import { readSectorPublication, type SectorPublication } from "@/lib/sources/sector-publication";
import { readMarketCaps } from "@/lib/valuation/market-caps";
import { readMarketLiveClose, validMarketLiveClose, withinClosingCapture } from "./market-live-close";
import { loadMarketLiveRegularCloses } from "./market-live-regular-closes";

export { marketLiveTradingWindow, resolveMarketLiveSession } from "@/lib/market/market-live-session";

const retryMs = 60_000;
const dayMs = 86_400_000;
const markets = {
  KOSPI: { index: "idx/kospi_dd_trd", stocks: "sto/stk_bydd_trd", indexName: "코스피" },
  KOSDAQ: { index: "idx/kosdaq_dd_trd", stocks: "sto/ksq_bydd_trd", indexName: "코스닥" },
} as const;

type Session = ReturnType<typeof resolveMarketLiveSession>;
type MarketCloses = { index: number | null; stocks: Map<string, number>; marketCaps: Map<string, number>; fetchedAt: string | null };

type CacheEntry<T> = { key: string; until: number; result: Promise<T> };
const dailyCache = new Map<string, CacheEntry<MarketCloses>>();
let memberCache: CacheEntry<{ members: MarketLiveMember[]; warnings: string[] }> | undefined;
let boardCache: CacheEntry<MarketLiveBoardData> | undefined;

function numberField(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).replaceAll(",", "");
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

async function publishedIndexClose(symbol: MarketLiveSymbol, date: string) {
  const file = path.join(process.cwd(), "public/data/market-indicators-live", symbol.toLowerCase());
  try {
    const [points, metadata] = await Promise.all([
      readFile(`${file}.json`, "utf8").then(JSON.parse) as Promise<{ date: string; value: unknown }[]>,
      readFile(`${file}.meta.json`, "utf8").then(JSON.parse),
    ]);
    if (metadata?.status !== "ok" || !isKrxCashIndexSource(metadata.source) ||
        typeof metadata.asOf !== "string" || metadata.asOf < date || metadata.basis !== `KRX 정규장 ${krxCloseTime(metadata.asOf)} KST`) return null;
    const value = points.find(point => point.date === date)?.value;
    return typeof value === "number" && Number.isFinite(value) && value > 0
      ? { value, fetchedAt: typeof metadata.fetchedAt === "string" ? metadata.fetchedAt : null }
      : null;
  } catch {
    return null;
  }
}

async function collectCloses(symbol: MarketLiveSymbol, date: string): Promise<MarketCloses> {
  const publishedCaps = readMarketCaps().catch(() => null);
  if (date === KR_CSAT_2026) {
    const [index, caps] = await Promise.all([publishedIndexClose(symbol, date), publishedCaps]);
    const stocks = new Map<string, number>();
    const marketCaps = new Map<string, number>();
    if (caps?.asOf === date) {
      for (const [code, price] of Object.entries(caps.closes)) {
        if (price == null || caps.securities?.[code]?.market !== symbol) continue;
        stocks.set(code, price);
        const cap = caps.values[code];
        if (cap != null) marketCaps.set(code, cap);
      }
    }
    // The sector publication supplies the same dated close when the latest caps have rolled forward.
    return {
      index: index?.value ?? null, stocks, marketCaps,
      fetchedAt: latestDataTime([index?.fetchedAt, stocks.size ? caps?.fetchedAt : null]),
    };
  }
  const { stocks, index, indexName } = markets[symbol];
  const key = date.replaceAll("-", "");
  const [stocksResult, indexResult] = await Promise.allSettled([requestKrxOpenApi(stocks, key), requestKrxOpenApi(index, key)]);
  const rows = new Map<string, number>();
  const marketCaps = new Map<string, number>();
  if (stocksResult.status === "fulfilled") {
    for (const row of stocksResult.value) {
      const price = numberField(row.TDD_CLSPRC);
      if (row.BAS_DD === key && typeof row.ISU_CD === "string" && /^[0-9A-Z]{6}$/.test(row.ISU_CD) && row.MKT_NM === symbol && price != null && price > 0) {
        rows.set(row.ISU_CD, price);
        const cap = numberField(row.MKTCAP);
        if (cap != null && cap > 0 && Number.isSafeInteger(cap)) marketCaps.set(row.ISU_CD, cap);
      }
    }
  }
  const officialStockCount = rows.size;
  const caps = await publishedCaps;
  if (caps?.asOf === date) {
    for (const [code, cap] of Object.entries(caps.values)) {
      if (caps.securities?.[code]?.market !== symbol) continue;
      const price = rows.get(code);
      const publishedClose = caps.closes[code];
      if (price === undefined && publishedClose != null) rows.set(code, publishedClose);
      if (cap != null && !marketCaps.has(code) && (price === undefined || price === publishedClose)) marketCaps.set(code, cap);
    }
  }
  const indexRows = indexResult.status === "fulfilled"
    ? indexResult.value.filter(row => row.BAS_DD === key && String(row.IDX_NM).replace(/\s/g, "") === indexName)
    : [];
  const close = indexRows.length === 1 ? numberField(indexRows[0].CLSPRC_IDX) : null;
  const officialIndex = close && close > 0 ? close : null;
  const fetchedAt = officialIndex !== null || officialStockCount ? new Date().toISOString() : null;
  const published = officialIndex === null ? await publishedIndexClose(symbol, date) : null;
  return {
    stocks: rows, marketCaps, index: officialIndex ?? published?.value ?? null,
    fetchedAt: latestDataTime([fetchedAt, published?.fetchedAt, rows.size > officialStockCount ? caps?.fetchedAt : null]),
  };
}

function loadCloses(symbol: MarketLiveSymbol, date: string | null) {
  if (!date) return Promise.resolve<MarketCloses>({ index: null, stocks: new Map(), marketCaps: new Map(), fetchedAt: null });
  const key = `${symbol}:${date}`;
  const saved = dailyCache.get(key);
  if (saved && saved.until > Date.now()) return saved.result;
  for (const [id, entry] of dailyCache) if (entry.until <= Date.now()) dailyCache.delete(id);
  const entry: CacheEntry<MarketCloses> = {
    key, until: Infinity,
    result: collectCloses(symbol, date).then(result => {
      entry.until = Date.now() + (result.index != null && result.stocks.size && result.marketCaps.size ? dayMs : retryMs);
      return result;
    }),
  };
  dailyCache.set(key, entry);
  return entry.result;
}

export function loadMarketLiveMembers(date: string, publication: Promise<SectorPublication | null>) {
  if (memberCache?.key === date && memberCache.until > Date.now()) return memberCache.result;
  const entry: NonNullable<typeof memberCache> = {
    key: date, until: Infinity,
    result: Promise.all([
      publication,
      Promise.allSettled(minerviniUniverseIds.map(universe => fetchIndexMembers(universe))),
    ]).then(([saved, results]) => {
      const warnings: string[] = [];
      const members = minerviniUniverseIds.flatMap((universe, i) => {
        const spec = minerviniUniverses[universe];
        const latest = saved && saved.snapshots[universe][saved.latestDate];
        const groups = new Map(latest?.rows.map(row => [row.code, row.industry]) ?? []);
        const result = results[i];
        if (result.status === "rejected") {
          warnings.push(latest ? `${spec.name} 구성종목 · ${latest.asOf} 저장 목록 사용` : `${spec.name} 구성종목을 불러오지 못했습니다.`);
        }
        const stocks = result.status === "fulfilled" ? result.value : latest?.rows ?? [];
        return stocks.map(stock => ({ code: stock.code, name: stock.name, market: spec.market, sector: classifySector(stock.code, groups.get(stock.code) ?? null) }));
      });
      entry.until = Date.now() + (warnings.length ? retryMs : dayMs);
      return { members, warnings };
    }),
  };
  memberCache = entry;
  return entry.result;
}

const emptyIndex = (symbol: MarketLiveSymbol): MarketLiveIndex => ({
  symbol, price: null, asOf: null, changePct: null, turnover: null, breadth: null, points: [],
});

async function loadSavedClose(date: string, baselineDate: string | null) {
  if (!baselineDate) return null;
  if (!process.env.VERCEL) {
    try {
      const local = validMarketLiveClose(readMarketLiveClose(date), date, baselineDate);
      if (local) return local;
    } catch { /* Use the published archive if the local reader is unavailable. */ }
  }
  const { readMarketLivePublication } = await import("./market-live-publication");
  return validMarketLiveClose(readMarketLivePublication(date)?.closingSnapshot, date, baselineDate);
}

export async function collectMarketLiveClosingSnapshot(verified: ReadonlySet<string>) {
  const { state, date, baselineDate, openAt, closeAt } = resolveMarketLiveSession(Date.now());
  if (state !== "closed" || !baselineDate || !hasMarketLiveClosingBasis(date, closeAt) || !withinClosingCapture(Date.now(), closeAt)) return null;
  const { members } = await loadMarketLiveMembers(date, readSectorPublication().catch(() => null));
  const codes = [...new Set(members.map(row => row.code))].filter(code => !verified.has(code));
  const now = Date.now();
  if (!withinClosingCapture(now, closeAt)) return null;
  const [quotes, caps] = await Promise.all([
    fetchNaverRegularClosingStocks(codes, { date, openAt, closeAt, now }),
    readMarketCaps().catch(() => null),
  ]);
  const stocks = quotes.map(quote => {
    if (caps?.asOf !== baselineDate) return quote;
    const baselineClose = caps.closes[quote.code];
    const marketCap = caps.values[quote.code];
    return { ...quote, baselineClose: baselineClose ?? undefined, marketCap: marketCap ?? undefined };
  });
  const snapshot = validMarketLiveClose({
    date, baselineDate, basis: "KRX_REGULAR_CLOSE", verification: krxCloseVerification, collectedAt: new Date().toISOString(), stocks,
  }, date, baselineDate);
  return { snapshot, total: new Set(members.map(row => row.code)).size };
}

async function collectBoard(session: Session): Promise<MarketLiveBoardData> {
  const { state, note, date, baselineDate, openAt, closeAt } = session;
  const frame = { state, note, date, baselineDate };
  if (state === "unconfirmed") {
    return { ...frame, collectedAt: new Date().toISOString(), indexes: marketLiveSymbols.map(emptyIndex),
      ...summarizeMarketLiveStocks([], [], new Map(), 0), warnings: [] };
  }
  const publication = readSectorPublication().catch(() => null);
  const indexFeed = marketLiveSymbols.map(symbol => fetchNaverLiveIndex(symbol, date, openAt, closeAt, Date.now()));
  const previousCloses = marketLiveSymbols.map(symbol => loadCloses(symbol, baselineDate));
  const standardClose = hasMarketLiveClosingBasis(date, closeAt);
  const finalCloses = state === "closed"
    ? Promise.all(marketLiveSymbols.map(symbol => loadCloses(symbol, standardClose ? date : null)))
    : Promise.resolve([]);
  const membership = loadMarketLiveMembers(date, publication);
  const savedClose = state === "closed" && standardClose ? loadSavedClose(date, baselineDate).catch(() => null) : Promise.resolve(null);
  const stockFeed = membership.then(async ({ members }) => {
    const at = Date.now();
    if (state === "closed") {
      return { quotes: [] as MarketLiveQuote[], failedBatches: 0 };
    }
    return fetchNaverLiveStocks(members.map(member => member.code), date, openAt, closeAt, at);
  });
  const [saved, liveIndexes, previous, final, { members, warnings: memberWarnings }, liveStocks, storedClose] = await Promise.all([
    publication, Promise.all(indexFeed), Promise.all(previousCloses), finalCloses, membership, stockFeed, savedClose,
  ]);
  const warnings = [...memberWarnings];
  const closeByCode = new Map<string, number>();
  const baselineCaps = new Map<string, number>();
  const savedFinal = new Map<string, number>();
  const publishedCloseUpdates: string[] = [];
  minerviniUniverseIds.forEach((universe, i) => {
    for (const [code, price] of previous[i].stocks) closeByCode.set(code, price);
    for (const [code, cap] of previous[i].marketCaps) baselineCaps.set(code, cap);
    for (const row of (baselineDate && saved?.snapshots[universe][baselineDate]?.rows) || []) {
      if (row.price != null && !closeByCode.has(row.code)) closeByCode.set(row.code, row.price);
    }
    const snapshot = state === "closed" && standardClose ? saved?.snapshots[universe][date] : undefined;
    for (const row of snapshot?.rows ?? []) {
      if (row.price != null && !final[i].stocks.has(row.code)) savedFinal.set(row.code, row.price);
    }
    if (snapshot?.rows.some(row => savedFinal.has(row.code))) publishedCloseUpdates.push(snapshot.fetchedAt);
  });

  const confirmedClosePrices = new Map([...savedFinal, ...final.flatMap(market => [...market.stocks])]);
  const closingSnapshot: MarketLiveClosingSnapshot | undefined = storedClose ?? undefined;
  const closingByCode = new Map(closingSnapshot?.stocks.map(stock => [stock.code, stock]));
  for (const stock of closingByCode.values()) {
    if (stock.baselineClose != null && !closeByCode.has(stock.code)) closeByCode.set(stock.code, stock.baselineClose);
    if (stock.marketCap != null && stock.baselineClose === closeByCode.get(stock.code) && !baselineCaps.has(stock.code)) {
      baselineCaps.set(stock.code, stock.marketCap);
    }
  }

  const closedStamp = new Date(closeAt).toISOString();
  const indexes = marketLiveSymbols.map((symbol, i) => {
    const live = liveIndexes[i];
    const isClosed = state === "closed";
    const price = isClosed ? final[i].index : live.price;
    const asOf = isClosed ? price == null ? null : closedStamp : live.asOf;
    const base = previous[i].index ?? (baselineDate && baselineDate !== KR_CSAT_2026 && live.previousDate === baselineDate ? live.previousClose : null);
    const changePct = marketLiveChange(price, base ?? undefined);
    const points = isClosed ? live.points.filter(point => Date.parse(point.time) < closeAt) : live.points;
    if (isClosed && price != null) points.push({ time: closedStamp, value: price });
    return {
      symbol, price, asOf, changePct, turnover: isClosed ? null : live.turnover,
      breadth: isClosed ? null : live.breadth, points, extremes: marketLiveIndexExtremes(points, base),
    };
  });
  let regularCloses: Awaited<ReturnType<typeof loadMarketLiveRegularCloses>> | undefined;
  if (state === "closed" && standardClose && baselineDate) {
    const missing = members.filter(({ code }) => !confirmedClosePrices.has(code) && !closingByCode.has(code)).map(({ code }) => code);
    const baselineWindow = krxCloseTime(baselineDate) === "15:30" ? marketLiveTradingWindow(baselineDate) : null;
    const baselineMissing = baselineWindow ? members.filter(({ code }) => !closeByCode.has(code)).map(({ code }) => code) : [];
    const [currentDay, priorDay] = await Promise.all([
      missing.length ? loadMarketLiveRegularCloses({ date, openAt, closeAt }, missing) : undefined,
      baselineWindow && baselineMissing.length ? loadMarketLiveRegularCloses({ date: baselineDate, ...baselineWindow }, baselineMissing) : undefined,
    ]);
    regularCloses = currentDay;
    for (const code of baselineMissing) {
      const quote = priorDay?.get(code);
      if (quote) closeByCode.set(code, quote.price);
    }
  }
  const regularCloseUpdates: string[] = [];
  const quotes = state === "closed" ? members.flatMap(member => {
    const closing = closingByCode.get(member.code);
    const fallback = regularCloses?.get(member.code);
    const price = confirmedClosePrices.get(member.code) ?? closing?.price ?? fallback?.price;
    if (!confirmedClosePrices.has(member.code) && !closing && fallback) regularCloseUpdates.push(fallback.fetchedAt);
    return price == null ? [] : [{ code: member.code, price, turnover: closing?.price === price ? closing.turnover : null, asOf: closedStamp }];
  }) : liveStocks.quotes;
  const now = Date.now();
  const reference = state === "auction" ? session.auctionAt : now;
  const summary = summarizeMarketLiveStocks(members, quotes, closeByCode,
    state === "closed" ? closeAt : reference - MARKET_LIVE_STALE_MS, state === "closed" ? "change" : "turnover",
    baselineCaps);
  if (liveStocks.failedBatches) warnings.push(`장중 종목 시세 ${liveStocks.failedBatches}개 묶음 조회 실패`);
  if (indexes.some(index => index.price == null)) {
    warnings.push(state !== "closed" ? "일부 지수 시세를 불러오지 못했습니다." : standardClose
      ? `일부 지수의 KRX ${krxCloseTime(date)} 종가 반영 대기 중입니다.`
      : "검증된 KRX 정규장 종가를 확인할 수 없습니다.");
  }
  if (state === "open" && indexes.some(index => index.asOf && now - Date.parse(index.asOf) > MARKET_LIVE_STALE_MS)) warnings.push("일부 지수 시세 수신이 90초 이상 지연됐습니다.");
  if (state === "closed" && standardClose && summary.breadth.compared < members.length) warnings.push(`KRX 정규장 종가 비교 가능 ${summary.breadth.compared}/${members.length}종목`);
  if (state !== "closed" && members.length && !summary.breadth.compared) warnings.push("최근 체결가와 직전 KRX 종가를 함께 확인한 종목이 없습니다.");
  if (!baselineDate) warnings.push("비교에 필요한 직전 거래일 KRX 정규장 종가를 확인할 수 없습니다.");
  const collectedAt = new Date(now).toISOString();
  const updatedAt = state === "closed"
    ? latestDataTime([...final.map(result => result.fetchedAt), ...publishedCloseUpdates, ...regularCloseUpdates, closingSnapshot?.collectedAt])
    : collectedAt;
  return { ...frame, collectedAt, updatedAt, indexes, ...summary, closingSnapshot, warnings };
}

export function loadMarketLiveBoard(now = Date.now()) {
  const session = resolveMarketLiveSession(now);
  const key = `${session.date}:${session.state}`;
  if (boardCache?.key === key && boardCache.until > Date.now()) return boardCache.result;
  const entry: CacheEntry<MarketLiveBoardData> = {
    key, until: Infinity,
    result: collectBoard(session).finally(() => { entry.until = Date.now() + MARKET_LIVE_POLL_MS - 1000; }),
  };
  boardCache = entry;
  return entry.result;
}
import { readFile } from "node:fs/promises";
import path from "node:path";
