import { fetchQuoteJson } from "./fetch-quote-json";
import { singleStockNames, type SingleStockProduct, type SingleStockSide } from "@/config/single-stock";
import { parseDecimal } from "@/lib/sources/proxy-board";
import { fetchKrx1530Closes } from "@/lib/sources/krx-daily-prices";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { marketLiveTradingWindow } from "@/lib/market/market-live-session";
import { localDate } from "@/lib/market/market-hours";
import { krxCloseTime } from "@/config/market-calendar";

/** 단일종목 레버리지·인버스. 괴리율은 현재가와 iNAV 의 차이다. */

export type SingleStockCard = {
  code: string;
  brand: string;
  product: string;
  side: SingleStockSide;
  price: number | null;
  change: number | null;
  changePct: number | null;
  premium: number | null;
  error?: string;
};

export type SingleStockGroup = {
  code: string;
  name: string;
  price: number | null;
  changePct: number | null;
  priceAsOf: string;
  priceBasis: "KRX_REGULAR_CLOSE" | "KRX_REGULAR_LIVE";
  priceTime: string | null;
  priceNotice?: string;
  products: SingleStockCard[];
};

export type SingleStockBoard = {
  asOf: string;
  names: SingleStockGroup[];
};

export function premiumPercent(price: number | null, iNav: number | null): number | null {
  if (price == null || iNav == null || iNav === 0) return null;
  return (price / iNav - 1) * 100;
}

export function parseSingleStockEtf(payload: unknown): { price: number; change: number | null; changePct: number | null; premium: number | null } | null {
  if (!payload || typeof payload !== "object") return null;
  const row = payload as Record<string, unknown>;
  const price = parseDecimal(row.closePrice);
  if (price == null) return null;
  const iNav = parseDecimal(row.iNav);
  return {
    price,
    change: parseDecimal(row.compareToPreviousClosePrice),
    changePct: parseDecimal(row.fluctuationsRatio),
    premium: premiumPercent(price, iNav),
  };
}

type FetchLike = typeof fetch;

export async function loadSingleStockBoard(fetchImpl: FetchLike = fetch, now = new Date()): Promise<SingleStockBoard> {
  const today = localDate(now.getTime());
  const window = marketLiveTradingWindow(today);
  const live = window && now.getTime() >= window.openAt && now.getTime() < window.closeAt ? window : null;
  let priceAsOf = today;
  let closeAvailable = false;
  try {
    priceAsOf = reviewedCloseSession(now, 0);
    closeAvailable = krxCloseTime(priceAsOf) === "15:30";
  } catch { /* Unverified sessions leave the close missing. */ }
  const names = await Promise.all(singleStockNames.map(name => loadName(fetchImpl, name, priceAsOf, today, now, live, closeAvailable)));
  return { asOf: now.toISOString(), names };
}

async function loadName(
  fetchImpl: FetchLike,
  spec: (typeof singleStockNames)[number],
  priceAsOf: string,
  today: string,
  now: Date,
  live: ReturnType<typeof marketLiveTradingWindow>,
  closeAvailable: boolean,
): Promise<SingleStockGroup> {
  const [underlying, ...products] = await Promise.all([
    live ? loadLiveUnderlying(fetchImpl, spec.code, today, closeAvailable ? priceAsOf : null, now, live)
      : closeAvailable ? loadUnderlying(fetchImpl, spec.code, priceAsOf)
        : Promise.resolve({ price: null, changePct: null, priceTime: null }),
    ...spec.products.map((product) => loadProduct(fetchImpl, product)),
  ]);
  const priceNotice = closeAvailable ? undefined : live
    ? "직전 거래일의 KRX 15:30 종가가 없어 등락률을 표시하지 않습니다."
    : priceAsOf + " KRX 15:30 종가는 결측입니다.";
  return { code: spec.code, name: spec.name, ...underlying, priceAsOf: live ? today : priceAsOf,
    priceBasis: live ? "KRX_REGULAR_LIVE" : "KRX_REGULAR_CLOSE", priceNotice, products };
}

async function loadLiveUnderlying(fetchImpl: FetchLike, code: string, today: string, previousDate: string | null, now: Date, window: NonNullable<ReturnType<typeof marketLiveTradingWindow>>): Promise<{price: number | null; changePct: number | null; priceTime: string | null}> {
  try {
    const [payload, closes] = await Promise.all([
      fetchQuoteJson(fetchImpl, `https://stock.naver.com/api/domestic/detail/${code}/detail?codeType=KRX`),
      previousDate ? fetchKrx1530Closes(code, previousDate, fetchImpl, 1).catch(() => []) : Promise.resolve([]),
    ]);
    const row = payload as Record<string, unknown>, stamp = String(row.tradeTime ?? "");
    const price = parseDecimal(row.nowPrice), previous = closes.at(-1)?.close;
    if (row.itemcode !== code || row.marketStatus !== "OPEN" || row.tradingSessionType !== "REGULAR_MARKET" || !/^\d{14}$/.test(stamp) || stamp.slice(0, 8) !== today.replaceAll("-", "") || price == null || price <= 0) throw new Error("KRX 정규장 시세 확인 실패");
    const time = `${today}T${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12, 14)}+09:00`;
    const tradedAt = Date.parse(time);
    if (!Number.isFinite(tradedAt) || tradedAt < window.openAt || tradedAt >= window.closeAt || tradedAt > now.getTime() + 60_000) throw new Error("KRX 체결 시각 오류");
    return { price, changePct: previous != null && previous > 0 ? (price / previous - 1) * 100 : null, priceTime: time };
  } catch { return { price: null, changePct: null, priceTime: null }; }
}

async function loadUnderlying(fetchImpl: FetchLike, code: string, asOf: string): Promise<{price: number | null; changePct: number | null; priceTime: string | null}> {
  try {
    const closes = await fetchKrx1530Closes(code, asOf, fetchImpl, 2);
    const price = closes.at(-1)?.close ?? null;
    const previousSession = reviewedCloseSession(new Date(`${asOf}T00:00:00+09:00`), 0);
    const previous = closes.at(-2)?.date === previousSession ? closes.at(-2)?.close ?? null : null;
    return { price, changePct: price != null && previous != null && previous > 0 ? (price / previous - 1) * 100 : null, priceTime: null };
  } catch {
    return { price: null, changePct: null, priceTime: null };
  }
}

async function loadProduct(fetchImpl: FetchLike, spec: SingleStockProduct): Promise<SingleStockCard> {
  const base = { code: spec.code, brand: spec.brand, product: spec.product, side: spec.side };
  try {
    const payload = await fetchQuoteJson(fetchImpl, `https://m.stock.naver.com/api/etf/${spec.code}/basic`);
    const quote = parseSingleStockEtf(payload);
    if (!quote) return { ...base, price: null, change: null, changePct: null, premium: null, error: "응답에 시세가 없습니다." };
    return { ...base, ...quote };
  } catch {
    return { ...base, price: null, change: null, changePct: null, premium: null, error: "조회에 실패했습니다." };
  }
}
