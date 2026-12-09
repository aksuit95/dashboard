import { usRegularCloseAt } from "@/lib/market/daily-close";
import { zonedTime } from "@/lib/market/market-hours";
import type { CloseBar } from "@/lib/market/adr-premium";

type Chart = {
  meta?: {
    symbol?: string; currency?: string; exchangeTimezoneName?: string; instrumentType?: string;
    regularMarketPrice?: number; regularMarketTime?: number;
    currentTradingPeriod?: { regular?: { start?: number; end?: number } };
  };
  timestamp?: number[];
  indicators?: { quote?: { close?: (number | null)[] }[] };
};

function readChart(payload: unknown): Chart | undefined {
  return (payload as { chart?: { result?: Chart[] } })?.chart?.result?.[0];
}

function barClose(chart: Chart, timestamp: number): number | null {
  const index = chart.timestamp?.indexOf(timestamp / 1000) ?? -1;
  const close = chart.indicators?.quote?.[0]?.close?.[index];
  return typeof close === "number" && Number.isFinite(close) && close > 0 ? close : null;
}

/** Accept only the requested completed US regular session, never pre/post-market prices. */
export function parseUsRegularClose(payload: unknown, symbol: string, date: string, now: Date): CloseBar | null {
  const chart = readChart(payload);
  const meta = chart?.meta;
  const start = zonedTime(date, 570, "America/New_York");
  const end = usRegularCloseAt(date);
  if (!chart || meta?.symbol !== symbol || meta.currency !== "USD" || meta.exchangeTimezoneName !== "America/New_York" || end > now.getTime()) return null;

  const period = meta.currentTradingPeriod?.regular;
  const periodStart = (period?.start ?? NaN) * 1000;
  const time = (meta.regularMarketTime ?? NaN) * 1000;
  const closingPrint = time >= end - 60_000 && time <= end + 60_000;
  const daily = barClose(chart, start);
  if (daily != null && (closingPrint || periodStart > end || time > end + 60_000)) return { date, close: daily };

  if (!Number.isFinite(meta.regularMarketPrice) || !(meta.regularMarketPrice! > 0) || !closingPrint
    || periodStart !== start || (period?.end ?? NaN) * 1000 !== end) return null;
  return { date, close: meta.regularMarketPrice! };
}

export async function fetchUsRegularClose(symbol: string, date: string, now: Date): Promise<CloseBar | null> {
  const response = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`, {
    cache: "no-store", headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`미국 정규장 종가 응답 ${response.status}`);
  return parseUsRegularClose(await response.json(), symbol, date, now);
}

/** USD/KRW quote from the five-minute bar ending at the US equity close. */
export function parseFxAtUsClose(payload: unknown, date: string, now: Date): CloseBar | null {
  const chart = readChart(payload);
  const end = usRegularCloseAt(date);
  if (!chart || chart.meta?.symbol !== "KRW=X" || chart.meta.currency !== "KRW" || chart.meta.instrumentType !== "CURRENCY"
    || end > now.getTime()) return null;
  const close = barClose(chart, end - 5 * 60_000);
  return close == null ? null : { date, close };
}

export async function fetchFxAtUsClose(date: string, now: Date, historical = false): Promise<CloseBar | null> {
  const closeTime = usRegularCloseAt(date) / 1000;
  const window = historical ? `period1=${closeTime - 2700}&period2=${closeTime + 300}` : "range=5d";
  const query = `/v8/finance/chart/KRW%3DX?interval=5m&${window}`;
  for (const host of ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]) {
    try {
      const response = await fetch(`https://${host}${query}`, {
        ...(historical ? { next: { revalidate: 86400 } } : { cache: "no-store" }),
        headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(historical ? 3500 : 15_000),
      });
      const close = response.ok ? parseFxAtUsClose(await response.json(), date, now) : null;
      if (close) return close;
    } catch {
      // Try the alternate Yahoo chart endpoint.
    }
  }
  return null;
}
