import { krxCloseTime } from "@/config/market-calendar";

const NAVER_MARKET_API = "https://stock.naver.com/api/securityService";
const NAVER_INDEX_CHART_API = "https://api.stock.naver.com/chart/domestic/index";
const STOCK_BATCH_SIZE = 100;

type IndexSymbol = "KOSPI" | "KOSDAQ";
type IndexPoint = { time: string; value: number };
type IndexBreadth = { advancers: number; decliners: number; unchanged: number };
type StockQuote = { code: string; price: number; turnover: number; asOf: string; openPrice?: number };
type Session = { date: string; openAt: number; closeAt: number; now: number };
type IndexChart = {
  points: IndexPoint[];
  previousClose: number | null;
  previousDate: string | null;
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function nonNegative(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function positive(value: unknown): number | null {
  const number = nonNegative(value);
  return number !== null && number > 0 ? number : null;
}

function compactDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{8}$/.test(value)) return null;
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === iso ? iso : null;
}

function compactTime(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{14}$/.test(value)) return null;
  const date = compactDate(value.slice(0, 8));
  return date && `${date}T${value.slice(8, 10)}:${value.slice(10, 12)}:${value.slice(12, 14)}+09:00`;
}

function sessionTime(value: unknown, session: Session): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?\+09:00$/.test(value) || value.slice(0, 10) !== session.date) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time < session.openAt || time > Math.min(session.closeAt, session.now)) return null;
  return value;
}

class NaverMarketHttpError extends Error {
  constructor(readonly status: number) {
    super(`네이버 장중 시세 HTTP ${status}`);
  }
}

export function isRetryableNaverStockMinuteError(error: unknown) {
  if (error instanceof NaverMarketHttpError) return error.status === 408 || error.status >= 500;
  return error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError");
}

async function readJson(url: string, fetcher: typeof fetch, batchSignal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(6000);
  const response = await fetcher(url, {
    cache: "no-store",
    signal: batchSignal ? AbortSignal.any([timeout, batchSignal]) : timeout,
    headers: { "user-agent": "Mozilla/5.0", accept: "application/json" },
  });
  if (!response.ok) throw new NaverMarketHttpError(response.status);
  return response.json();
}

export async function fetchNaverStockMinuteChart(code: string, session: Session, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const chart = record(await readJson(`${NAVER_MARKET_API}/chart/domestic/item/${code}?periodType=day`, fetcher, signal));
  if (chart.code !== code || chart.stockExchangeType !== "KRX" || chart.infoType !== "item" || chart.periodType !== "day") {
    throw new Error("네이버 KRX 종목 분봉 기준 불일치");
  }
  if (compactDate(chart.tradeBaseAt) === session.date && Array.isArray(chart.priceInfos)) return chart;
  if (session.now >= session.closeAt && compactDate(chart.lastTradeBaseAt) === session.date && Array.isArray(chart.lastPriceInfos)) {
    return { priceInfos: chart.lastPriceInfos };
  }
  throw new Error("네이버 KRX 종목 분봉 기준 불일치");
}

// All stocks in one replay share the same session and collection cutoff.
export function createStockMinuteParser(session: Session) {
  const allowed = new Map<string, number>();
  const midnight = Date.parse(`${session.date}T00:00:00+09:00`);
  const latest = Math.min(session.closeAt, session.now, midnight + 86_400_000 - 1);
  for (let at = Math.max(midnight, Math.ceil(session.openAt / 60_000) * 60_000); at <= latest; at += 60_000) {
    // Minute-start labels require a completed minute, except the closing print.
    if (at < session.closeAt && at + 60_000 > session.now) continue;
    allowed.set(seoulStamp(at), at);
  }
  return (chart: Record<string, unknown>) => {
    const points = new Map<number, number>();
    if (!Array.isArray(chart.priceInfos)) return points;
    for (const item of chart.priceInfos) {
      const row = record(item);
      const stamp = row.localDateTime;
      if (typeof stamp !== "string") continue;
      const at = allowed.get(stamp);
      if (at === undefined) continue;
      const price = positive(row.currentPrice);
      if (price !== null) points.set(at, price);
    }
    return points;
  };
}

export function naverStockPreviousKrxClose(chart: Record<string, unknown>, baselineDate: string) {
  if (compactDate(chart.lastTradeBaseAt) !== baselineDate || !Array.isArray(chart.lastPriceInfos)) return null;
  const stamp = baselineDate.replaceAll("-", "") + krxCloseTime(baselineDate).replace(":", "") + "00";
  const atClose = positive(record(chart.lastPriceInfos.find(item => record(item).localDateTime === stamp)).currentPrice);
  // The previous series can continue to 20:00; require the regular close bar and its reference price to agree.
  return atClose !== null && atClose === positive(chart.lastClosePrice) ? atClose : null;
}

export async function fetchNaverKrxStockBatch(codes: string[], fetcher: typeof fetch = fetch) {
  const body = record(await readJson(`${NAVER_MARKET_API}/integration/price?domesticKrxCodes=${codes.join(",")}`, fetcher));
  const krx = record(body.domesticKrx);
  if (!Object.keys(krx).length) throw new Error("네이버 KRX 장중 종목 응답 없음");
  return krx;
}

function isKrxStock(row: Record<string, unknown>, code: string) {
  return row.itemCode === code && row.stockEndType === "stock" && row.currencyType === "KRW" &&
    (row.stockExchangeType === "KOSPI" || row.stockExchangeType === "KOSDAQ");
}

export async function fetchNaverKrxTradingHalts(codes: string[], session: Session, fetcher: typeof fetch = fetch) {
  const batches = [];
  for (let start = 0; start < codes.length; start += STOCK_BATCH_SIZE) {
    const batch = codes.slice(start, start + STOCK_BATCH_SIZE);
    batches.push(fetchNaverKrxStockBatch(batch, fetcher).then(rows => batch.filter(code => {
      const row = record(rows[code]);
      return isKrxStock(row, code) && row.tradableStatus === "halt" && sessionTime(row.localTradedAt, session) !== null;
    })));
  }
  return (await Promise.allSettled(batches)).flatMap(batch => batch.status === "fulfilled" ? batch.value : []);
}

export async function fetchNaverRegularClosingStocks(codes: string[], session: Session, fetcher: typeof fetch = fetch) {
  if (session.now < session.closeAt || krxCloseTime(session.date) !== "15:30") return [];
  const batches = [];
  for (let start = 0; start < codes.length; start += STOCK_BATCH_SIZE) {
    const batch = codes.slice(start, start + STOCK_BATCH_SIZE);
    batches.push(fetchNaverKrxStockBatch(batch, fetcher).then(rows => batch.flatMap(code => {
      const row = record(rows[code]);
      const stamp = typeof row.localTradedAt === "string" ? Date.parse(row.localTradedAt) : NaN;
      if (!isKrxStock(row, code) || !Number.isFinite(stamp) || stamp < session.closeAt || stamp > Date.now()) return [];
      const price = positive(row.currentPrice), volume = positive(row.accumulatedTradingVolume);
      const turnover = positive(row.accumulatedTradingValue);
      return price !== null && volume !== null && turnover !== null && [price, volume, turnover].every(Number.isSafeInteger)
        ? [{ code, price, volume, turnover }] : [];
    })));
  }
  const candidates = (await Promise.allSettled(batches)).flatMap(batch => batch.status === "fulfilled" ? batch.value : []);
  const deadline = AbortSignal.timeout(45_000);
  const stamp = session.date.replaceAll("-", "") + "153000";
  const verified: typeof candidates = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(20, candidates.length) }, async () => {
    while (next < candidates.length && !deadline.aborted) {
      const candidate = candidates[next++];
      try {
        const chart = await fetchNaverStockMinuteChart(candidate.code, session, deadline, fetcher);
        const print = Array.isArray(chart.priceInfos) ? chart.priceInfos.find(row => record(row).localDateTime === stamp) : undefined;
        // A 15:30 quote timestamp can still carry the 15:19 price and volume.
        if (positive(record(print).currentPrice) === candidate.price &&
            positive(record(print).accumulatedTradingVolume) === candidate.volume) verified.push(candidate);
      } catch { /* No exact KRX closing print verified for this candidate. */ }
    }
  }));
  return verified;
}

async function stockBatch(codes: string[], session: Session, fetcher: typeof fetch): Promise<StockQuote[]> {
  const krx = await fetchNaverKrxStockBatch(codes, fetcher);
  const quotes: StockQuote[] = [];
  for (const code of codes) {
    const row = record(krx[code]);
    if (!isKrxStock(row, code) || row.tradableStatus !== "tradable") continue;
    // The explicitly selected KRX group also carries an NXT quote inside overMarketPriceInfo.
    const price = positive(row.currentPrice);
    const openPrice = positive(row.openPrice);
    const turnover = nonNegative(row.accumulatedTradingValue);
    const asOf = sessionTime(row.localTradedAt, session);
    if (price !== null && turnover !== null && asOf) quotes.push({ code, price, turnover, asOf, openPrice: openPrice ?? undefined });
  }
  return quotes;
}

export async function fetchNaverLiveStocks(codes: string[], date: string, openAt: number, closeAt: number, now: number, fetcher: typeof fetch = fetch) {
  const unique = [...new Set(codes.filter(code => /^[A-Z0-9]{6}$/.test(code)))];
  const session = { date, openAt, closeAt, now };
  const requests = [];
  for (let i = 0; i < unique.length; i += STOCK_BATCH_SIZE) {
    requests.push(stockBatch(unique.slice(i, i + STOCK_BATCH_SIZE), session, fetcher));
  }
  const batches = await Promise.allSettled(requests);
  const quotes = batches.flatMap(batch => batch.status === "fulfilled" ? batch.value : []);
  const failedBatches = batches.filter(batch => batch.status === "rejected").length;
  return { quotes, failedBatches };
}

function parseBreadth(value: unknown): IndexBreadth | null {
  const row = record(value);
  if (row.exchangeType !== "KRX") return null;
  const advancers = nonNegative(row.risingCount);
  const decliners = nonNegative(row.fallingCount);
  const unchanged = nonNegative(row.unchangedCount);
  if (advancers === null || decliners === null || unchanged === null || ![advancers, decliners, unchanged].every(Number.isInteger) ||
      advancers + decliners + unchanged === 0) return null;
  return { advancers, decliners, unchanged };
}

function parseIndexQuote(payload: unknown, symbol: IndexSymbol, session: Session) {
  const data = indexQuoteData(payload, symbol);
  if (!data) return null;
  const price = positive(data.price.currentPrice);
  if (session.now >= session.closeAt) {
    if (!isClosedKrxIndex(data.price, session.date) || price === null) return null;
    return { price, asOf: new Date(session.closeAt).toISOString(), turnover: null, breadth: null };
  }
  const asOf = sessionTime(data.price.localTradedAt, session);
  if (price === null || !asOf) return null;
  return { price, asOf, turnover: nonNegative(data.price.tradingValue), breadth: parseBreadth(data.breadth) };
}

function indexQuoteData(payload: unknown, symbol: IndexSymbol) {
  const row = record(record(record(payload).domesticIndex)[symbol]);
  const meta = record(row.meta);
  if (row.itemCode !== symbol || meta.exchangeCode !== "KRX" || meta.marketCode !== symbol || meta.zoneId !== "Asia/Seoul") return null;
  return { price: record(row.price), breadth: row.breadth };
}

function isClosedKrxIndex(quote: Record<string, unknown>, date: string) {
  const stamp = typeof quote.localTradedAt === "string" ? quote.localTradedAt : "";
  const close = Date.parse(`${date}T${krxCloseTime(date)}:00+09:00`);
  const tradedAt = Date.parse(stamp);
  return quote.marketStatus === "CLOSE" && stamp.slice(0, 10) === date && stamp.endsWith("+09:00") &&
    Number.isFinite(tradedAt) && tradedAt >= close;
}

export async function fetchNaverKrxIndexCloseTurnover(symbol: IndexSymbol, date: string, verifiedClose: number, fetcher: typeof fetch = fetch) {
  const payload = await readJson(`${NAVER_MARKET_API}/integration/v1/indicators?domesticIndexCodes=${symbol}`, fetcher);
  const quote = indexQuoteData(payload, symbol)?.price;
  const turnover = positive(quote?.tradingValue);
  if (!quote || !isClosedKrxIndex(quote, date) || positive(quote.currentPrice) !== verifiedClose ||
      turnover === null || !Number.isSafeInteger(turnover)) {
    throw new Error(`${symbol} 네이버 KRX 정규장 마감 거래대금 미확인`);
  }
  return turnover;
}

function indexPoints(prices: unknown, session: Session): IndexPoint[] {
  if (!Array.isArray(prices)) return [];
  const pointsByTime = new Map<string, IndexPoint>();
  for (const item of prices) {
    const info = record(item);
    const time = sessionTime(compactTime(info.localDateTime), session);
    const value = positive(info.currentPrice);
    if (time && value !== null) pointsByTime.set(time, { time, value });
  }
  return [...pointsByTime.values()].sort((a, b) => a.time.localeCompare(b.time));
}

function parseIndexChart(payload: unknown, symbol: IndexSymbol, session: Session): IndexChart | null {
  const row = record(payload);
  if (row.code !== symbol || row.stockExchangeType !== "KRX" || row.infoType !== "index" ||
      row.periodType !== "day" || compactDate(row.tradeBaseAt) !== session.date) return null;
  const previousDate = compactDate(row.lastTradeBaseAt);
  const previousClose = previousDate && previousDate < session.date ? positive(row.lastClosePrice) : null;
  return { points: indexPoints(row.priceInfos, session), previousClose, previousDate: previousClose === null ? null : previousDate };
}

function seoulStamp(time: number) {
  return new Date(time + 9 * 60 * 60_000).toISOString().slice(0, 19).replace(/\D/g, "");
}

async function fetchIndexMinuteRange(symbol: IndexSymbol, session: Session, fetcher: typeof fetch) {
  const query = new URLSearchParams({
    startDateTime: seoulStamp(session.openAt),
    endDateTime: seoulStamp(Math.min(session.now, session.closeAt)),
  });
  return readJson(`${NAVER_INDEX_CHART_API}/${symbol}/minute?${query}`, fetcher)
    .then(payload => indexPoints(payload, session)).catch(() => []);
}

export async function fetchNaverLiveIndex(symbol: IndexSymbol, date: string, openAt: number, closeAt: number, now: number, fetcher: typeof fetch = fetch) {
  const session = { date, openAt, closeAt, now };
  const closed = now >= closeAt;
  const [quote, chart, closedPoints] = await Promise.all([
    readJson(`${NAVER_MARKET_API}/integration/v1/indicators?domesticIndexCodes=${symbol}&includeBreadth=true`, fetcher)
      .then(payload => parseIndexQuote(payload, symbol, session)).catch(() => null),
    readJson(`${NAVER_MARKET_API}/chart/domestic/index/${symbol}?periodType=day`, fetcher)
      .then(payload => parseIndexChart(payload, symbol, session)).catch(() => null),
    closed ? fetchIndexMinuteRange(symbol, session, fetcher) : Promise.resolve([]),
  ]);
  const dayPoints = chart?.points ?? [];
  // The day feed may roll over before the KRX opens and carries only a shortened previous chart.
  const missingOpening = !dayPoints[0] || Date.parse(dayPoints[0].time) > openAt;
  const ranged = !closed && missingOpening && now >= openAt + 60_000
    ? await fetchIndexMinuteRange(symbol, session, fetcher)
    : closedPoints;
  const points = ranged.length
    ? [...new Map([...dayPoints, ...ranged].map(point => [point.time, point])).values()].sort((a, b) => a.time.localeCompare(b.time))
    : dayPoints;
  // The final index can settle after the 15:30 bar. Only a closed KRX quote confirms it.
  const point = closed ? undefined : points.at(-1);
  return {
    price: quote?.price ?? point?.value ?? null,
    asOf: quote?.asOf ?? point?.time ?? null,
    points,
    previousClose: chart?.previousClose ?? null,
    previousDate: chart?.previousDate ?? null,
    turnover: quote?.turnover ?? null,
    breadth: quote?.breadth ?? null,
  };
}
