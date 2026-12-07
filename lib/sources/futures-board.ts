import { parseDecimal } from "@/lib/sources/proxy-board";
import { loadNightFutures } from "@/lib/sources/night-futures";
import { marketLiveGlobalQuotes } from "@/config/market-live-global";
import { localDate, shiftDate, zonedTime } from "@/lib/market/market-hours";

/** 글로벌 시장 카드. 해외 지표는 Yahoo, 코스피200 주간은 Naver, 야간은 PreKOSPI 수집 기록. */

export type MarketCard = {
  id: string;
  name: string;
  symbol: string;
  venue: string;
  price: number | null;
  change: number | null;
  changePct: number | null;
  session: "live" | "open" | "break" | "pre" | "unknown" | "closed" | "missing";
  openUntil?: number;
  tradedAt?: string;
  delayed?: boolean;
  sourceName?: string;
  sourceUrl?: string;
  changeBasis?: string;
  sessionNote?: string;
  /** points 는 소수 2자리, percent 는 % , usd 는 $, krw 는 환율 */
  unit: "points" | "percent" | "usd" | "krw";
  error?: string;
};

export type MarketBoard = {
  asOf: string;
  futures: MarketCard[];
  asia: MarketCard[];
  usIndices: MarketCard[];
  europe: MarketCard[];
  usIndicators: MarketCard[];
  currencies: MarketCard[];
  macro: MarketCard[];
};

export type YahooChartQuote = {
  price: number;
  change: number | null;
  changePct: number | null;
  tradedAtMs: number | null;
  regularSession: { startMs: number; endMs: number } | null;
};

const FRESH_MS = 20 * 60 * 1000;

export function parseYahooChartQuote(payload: unknown): YahooChartQuote | null {
  if (!payload || typeof payload !== "object") return null;
  const result = (payload as { chart?: { result?: unknown[] } }).chart?.result?.[0];
  if (!result || typeof result !== "object") return null;
  const meta = (result as { meta?: unknown }).meta;
  if (!meta || typeof meta !== "object") return null;
  const row = meta as Record<string, unknown>;
  const price = parseDecimal(row.fulldayPrice) ?? parseDecimal(row.regularMarketPrice);
  if (price == null) return null;
  const explicitChange = parseDecimal(row.fulldayChange);
  const previous = parseDecimal(row.chartPreviousClose);
  const change = explicitChange ?? (previous == null ? null : price - previous);
  const explicitPct = parseDecimal(row.fulldayChangePercent) ?? parseDecimal(row.regularMarketChangePercent);
  const changePct = explicitPct ?? (change == null || previous == null || previous === 0 ? null : (change / previous) * 100);
  const tradedAt = parseDecimal(row.regularMarketTime);
  const regular = (row.currentTradingPeriod as { regular?: { start?: unknown; end?: unknown } } | undefined)?.regular;
  const start = parseDecimal(regular?.start);
  const end = parseDecimal(regular?.end);
  return {
    price,
    change,
    changePct,
    tradedAtMs: tradedAt == null ? null : tradedAt * 1000,
    regularSession: start != null && end != null && end > start ? { startMs: start * 1000, endMs: end * 1000 } : null,
  };
}

export function parseNaverFuturesQuote(payload: unknown): { price: number; change: number | null; changePct: number | null; session: "open" | "closed"; tradedAt?: string; delayed: boolean } | null {
  if (!payload || typeof payload !== "object") return null;
  const row = payload as Record<string, unknown>;
  const price = parseDecimal(row.closePrice);
  if (price == null) return null;
  const tradedAtMs = typeof row.localTradedAt === "string" ? Date.parse(row.localTradedAt) : NaN;
  return {
    price,
    change: parseDecimal(row.compareToPreviousClosePrice),
    changePct: parseDecimal(row.fluctuationsRatio),
    session: row.marketStatus === "OPEN" ? "open" : "closed",
    ...(Number.isFinite(tradedAtMs) ? { tradedAt: new Date(tradedAtMs).toISOString() } : {}),
    delayed: (parseDecimal(row.delayTime) ?? 0) > 0,
  };
}

/** 미국 정규장 09:30–16:00 뉴욕. 주말은 장마감. */
export function usCashSession(now: Date): "live" | "closed" {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const weekday = parts.find((part) => part.type === "weekday")?.value ?? "";
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const minute = Number(parts.find((part) => part.type === "minute")?.value);
  if (weekday === "Sat" || weekday === "Sun") return "closed";
  const minutes = (hour === 24 ? 0 : hour) * 60 + minute;
  if (minutes >= 9 * 60 + 30 && minutes < 16 * 60) return "live";
  return "closed";
}

export function clockSession(tradedAtMs: number | null, nowMs: number): "live" | "closed" {
  if (tradedAtMs == null || !Number.isFinite(tradedAtMs)) return "closed";
  return nowMs - tradedAtMs <= FRESH_MS ? "live" : "closed";
}

/** Exchange sessions and quote freshness are independent. Vendor periods guard against holidays. */
export function asiaMarketSession(symbol: string, period: YahooChartQuote["regularSession"], now: Date): MarketCard["session"] {
  return asiaMarketStatus(symbol, period, now).session;
}

function asiaMarketStatus(symbol: string, period: YahooChartQuote["regularSession"], now: Date): Pick<MarketCard, "session" | "openUntil"> {
  const japan = symbol === "^N225";
  const taiwan = symbol === "^TWII";
  const hongKong = symbol === "^HSI" || symbol === "HSTECH.HK";
  const india = symbol === "^NSEI";
  const timeZone = japan ? "Asia/Tokyo" : taiwan ? "Asia/Taipei" : india ? "Asia/Kolkata" : hongKong ? "Asia/Hong_Kong" : "Asia/Shanghai";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const read = (key: string) => parts.find((part) => part.type === key)?.value;
  if (read("weekday") === "Sat" || read("weekday") === "Sun") return { session: "closed" };
  const minute = Number(read("hour")) * 60 + Number(read("minute"));
  // https://www.twse.com.tw/en/about/company/service.html
  // https://english.sse.com.cn/start/trading/schedule/
  // https://www.jpx.co.jp/english/equities/trading/domestic/01.html
  const start = taiwan || japan ? 540 : india ? 555 : 570;
  const end = japan || india ? 930 : taiwan ? 810 : hongKong ? 960 : 900;
  if (minute >= end) return { session: "closed" };
  const date = localDate(now.getTime(), timeZone);
  if (!period || localDate(period.startMs, timeZone) !== date) return { session: "unknown" };
  if (now.getTime() >= period.endMs) return { session: "closed" };
  if (minute < start) return { session: "pre" };
  if (now.getTime() < period.startMs) return { session: "unknown" };
  const lunchStart = taiwan || india ? end : hongKong ? 720 : 690;
  const lunchEnd = japan ? 750 : 780;
  if (minute >= lunchStart && minute < lunchEnd) return { session: "break" };
  const boundary = minute < lunchStart ? lunchStart : end;
  return { session: "open", openUntil: Math.min(period.endMs, zonedTime(date, boundary, timeZone)) };
}

function cmeEquityStatus(tradedAt: number | null, now: number): Pick<MarketCard, "session" | "openUntil"> {
  const zone = "America/Chicago";
  const date = localDate(now, zone);
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const afternoonPause = zonedTime(date, 15 * 60 + 15, zone);
  const afternoonResume = zonedTime(date, 15 * 60 + 30, zone);
  const close = zonedTime(date, 16 * 60, zone);
  const reopen = zonedTime(date, 17 * 60, zone);
  if (weekday === 6 || (weekday === 0 && now < reopen) || (weekday === 5 && now >= close)) return { session: "closed" };
  if (now >= afternoonPause && now < reopen && (now < afternoonResume || now >= close)) return { session: "break" };
  const evening = now >= reopen;
  const start = evening ? reopen : now >= afternoonResume ? afternoonResume : zonedTime(shiftDate(date, -1), 17 * 60, zone);
  const end = evening ? zonedTime(shiftDate(date, 1), 15 * 60 + 15, zone) : now < afternoonPause ? afternoonPause : close;
  // The vendor's futures period can start at midnight even on Sunday. Require a recent print in the actual session.
  if (tradedAt == null || tradedAt < start || tradedAt > now || now - tradedAt >= FRESH_MS) return { session: "unknown" };
  return { session: "open", openUntil: Math.min(end, tradedAt + FRESH_MS) };
}

/** Vendor periods include local DST and trading-day adjustments; missing periods stay unknown. */
export function vendorCashSession(period: YahooChartQuote["regularSession"], now: Date, timeZone: string): MarketCard["session"] {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(now);
  if (weekday === "Sat" || weekday === "Sun") return "closed";
  const date = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  if (!period || date.format(new Date(period.startMs)) !== date.format(now)) return "unknown";
  if (now.getTime() < period.startMs) return "pre";
  return now.getTime() < period.endMs ? "open" : "closed";
}

type FetchLike = typeof fetch;

async function getJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  const response = await fetchImpl(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
    headers: { accept: "application/json", "user-agent": "Mozilla/5.0" },
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

const futuresSpec = [
  { id: "NQ=F", name: "나스닥100 선물", symbol: "NQUSD", venue: "CME · 24h", unit: "points" as const, session: "clock" as const },
  { id: "ES=F", name: "S&P 500 선물", symbol: "ESUSD", venue: "CME · 24h", unit: "points" as const, session: "clock" as const },
];

const asiaSpec = [
  { id: "^N225", name: "닛케이225", symbol: "N225", venue: "일본 · 현물 지수", unit: "points" as const, session: "clock" as const },
  { id: "^TWII", name: "대만 가권", symbol: "TWII", venue: "대만 · 현물 지수", unit: "points" as const, session: "clock" as const },
  { id: "000688.SS", name: "중국 과창판50", symbol: "000688", venue: "상하이 · STAR 50 현물 지수", unit: "points" as const, session: "clock" as const },
  { id: "^HSI", name: "홍콩 항셍", symbol: "HSI", venue: "홍콩 · 현물 지수", unit: "points" as const, session: "clock" as const },
  { id: "HSTECH.HK", name: "홍콩 항셍테크", symbol: "HSTECH", venue: "홍콩 · 현물 지수", unit: "points" as const, session: "clock" as const },
  { id: "000001.SS", name: "중국 상하이종합", symbol: "000001", venue: "상하이 · 현물 지수", unit: "points" as const, session: "clock" as const },
  { id: "399106.SZ", name: "중국 심천종합", symbol: "399106", venue: "선전 · 현물 지수", unit: "points" as const, session: "clock" as const },
  { id: "399006.SZ", name: "중국 차이넥스트", symbol: "399006", venue: "선전 · ChiNext 현물 지수", unit: "points" as const, session: "clock" as const },
  { id: "^NSEI", name: "인도 NIFTY 50", symbol: "NIFTY50", venue: "인도 NSE · 현물 지수", unit: "points" as const, session: "clock" as const },
];

const usIndicesSpec = [
  { id: "^IXIC", name: "나스닥 종합", symbol: "IXIC", venue: "미국 · 현물 지수" },
  { id: "^GSPC", name: "S&P 500", symbol: "SPX", venue: "미국 · 현물 지수" },
  { id: "^DJI", name: "다우존스 산업평균", symbol: "DJI", venue: "미국 · 현물 지수" },
  { id: "^RUT", name: "러셀2000", symbol: "RUT", venue: "미국 · 현물 지수" },
].map((spec) => ({ ...spec, unit: "points" as const, session: "cash" as const, timeZone: "America/New_York" }));

const europeSpec = [
  { id: "^FTSE", name: "영국 FTSE 100", symbol: "FTSE", venue: "영국 · 현물 지수", timeZone: "Europe/London" },
  { id: "^GDAXI", name: "독일 DAX", symbol: "DAX", venue: "독일 · 현물 지수", timeZone: "Europe/Berlin" },
  { id: "^FCHI", name: "프랑스 CAC 40", symbol: "CAC40", venue: "프랑스 · 현물 지수", timeZone: "Europe/Paris" },
].map((spec) => ({ ...spec, unit: "points" as const, session: "cash" as const }));

const usIndicatorsSpec = [
  { id: "^SOX", name: "필라델피아 반도체 SOX", symbol: "SOX", venue: "미국 · 현물 지수", unit: "points" as const, session: "clock" as const },
  { id: "^VIX", name: "VIX 변동성 지수", symbol: "VIX", venue: "CBOE · 현물 지수", unit: "points" as const, session: "clock" as const },
];

const currenciesSpec = [
  { id: "KRW=X", name: "원/달러 환율", symbol: "USDKRW", venue: "FX · 24h", unit: "krw" as const, session: "clock" as const },
  { id: "DX-Y.NYB", name: "달러 인덱스 DXY", symbol: "DXY", venue: "ICE · 달러 지수", unit: "points" as const, session: "clock" as const },
];

const macroSpec = [
  { id: "^TNX", name: "미국 10년 국채 금리", symbol: "^TNX", venue: "CBOE", unit: "percent" as const, session: "us-cash" as const },
  { id: "CL=F", name: "WTI 원유", symbol: "CLUSD", venue: "NYMEX · 24h", unit: "usd" as const, session: "clock" as const },
];

async function yahooCard(
  fetchImpl: FetchLike,
  spec: (typeof futuresSpec)[number] | (typeof macroSpec)[number] | (typeof asiaSpec)[number] | (typeof usIndicesSpec)[number] | (typeof europeSpec)[number] | (typeof usIndicatorsSpec)[number] | (typeof currenciesSpec)[number],
  now: Date,
  range: "1d" | "5d" = "5d",
): Promise<MarketCard> {
  try {
    const payload = await getJson(fetchImpl, `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(spec.id)}?interval=1d&range=${range}`);
    const quote = parseYahooChartQuote(payload);
    if (!quote) return blank(spec, "응답에 시세가 없습니다.");
    const isAsia = asiaSpec.some((item) => item.id === spec.id);
    const status = isAsia ? asiaMarketStatus(spec.id, quote.regularSession, now)
      : range === "1d" && futuresSpec.some(item => item.id === spec.id) ? cmeEquityStatus(quote.tradedAtMs, now.getTime())
      : { session: spec.session === "cash" ? vendorCashSession(quote.regularSession, now, spec.timeZone)
        : spec.session === "us-cash" ? usCashSession(now) : clockSession(quote.tradedAtMs, now.getTime()) };
    return {
      ...spec, price: quote.price, change: quote.change, changePct: quote.changePct, ...status,
      ...(quote.tradedAtMs == null ? {} : { tradedAt: new Date(quote.tradedAtMs).toISOString() }),
      delayed: status.session === "open" && (quote.tradedAtMs == null || now.getTime() - quote.tradedAtMs > FRESH_MS),
    };
  } catch {
    return blank(spec, "조회에 실패했습니다.");
  }
}

function blank(spec: { id: string; name: string; symbol: string; venue: string; unit: MarketCard["unit"] }, error: string): MarketCard {
  return { ...spec, price: null, change: null, changePct: null, session: "missing", error };
}

export function loadMarketLiveGlobalQuotes(fetchImpl: FetchLike = fetch, now = new Date()) {
  const specs = [...futuresSpec, ...asiaSpec].filter(spec => marketLiveGlobalQuotes.some(({ id }) => id === spec.id));
  return Promise.all(specs.map(spec => yahooCard(fetchImpl, spec, now, "1d")));
}

export async function loadMarketBoard(fetchImpl: FetchLike = fetch, now = new Date()): Promise<MarketBoard> {
  const [night, kospi, futures, asia, usIndices, europe, usIndicators, currencies, macro] = await Promise.all([
    loadNightFutures(fetchImpl, now),
    loadKospiFutures(fetchImpl),
    Promise.all(futuresSpec.map((spec) => yahooCard(fetchImpl, spec, now))),
    Promise.all(asiaSpec.map((spec) => yahooCard(fetchImpl, spec, now))),
    Promise.all(usIndicesSpec.map((spec) => yahooCard(fetchImpl, spec, now))),
    Promise.all(europeSpec.map((spec) => yahooCard(fetchImpl, spec, now))),
    Promise.all(usIndicatorsSpec.map((spec) => yahooCard(fetchImpl, spec, now))),
    Promise.all(currenciesSpec.map((spec) => yahooCard(fetchImpl, spec, now))),
    Promise.all(macroSpec.map((spec) => yahooCard(fetchImpl, spec, now))),
  ]);
  return {
    asOf: now.toISOString(),
    futures: [night, kospi, ...futures],
    asia,
    usIndices,
    europe,
    usIndicators,
    currencies,
    macro,
  };
}

async function loadKospiFutures(fetchImpl: FetchLike): Promise<MarketCard> {
  // Naver FUT is the daytime contract quote; it does not supply the night session.
  const spec = { id: "FUT", name: "코스피200 주간선물", symbol: "FUT", venue: "KRX · 주간 · 20분 지연", unit: "points" as const };
  try {
    const payload = await getJson(fetchImpl, "https://m.stock.naver.com/api/index/FUT/basic");
    const quote = parseNaverFuturesQuote(payload);
    if (!quote) return blank(spec, "응답에 시세가 없습니다.");
    return { ...spec, ...quote };
  } catch {
    return blank(spec, "조회에 실패했습니다.");
  }
}
