import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { krxCloseTime } from "@/config/market-calendar";
import { marketLiveTradingWindow } from "@/lib/market/market-live-session";
import { fetchKrxDailyObservations } from "@/lib/sources/krx-daily-prices";
import { fetchNaverStockMinuteChart } from "@/lib/sources/naver-market-live";
import { readSectorPublication } from "@/lib/sources/sector-publication";
import { closingActivityBackfillPath, closingActivityBackfillSource, type ClosingActivityBackfill } from "@/lib/stock-changes/closing-activity-backfill";
import { recentSessions } from "@/lib/stock-changes/prices";
import { codePattern } from "@/lib/stock-changes/rank";

type Quote = {
  date: string; symbolCode: string; exchangeCountry: string;
  tradePrice: number; accTradePrice: number; accTradeVolume: number;
  periodTradePrice: number; periodTradeVolume: number;
  totalAccTradePrice: number; totalAccTradeVolume: number;
};

const origin = "https://finance.daum.net";
const fetcher: typeof fetch = (url, options) => {
  const timeout = AbortSignal.timeout(7000);
  return fetch(url, { ...options, signal: options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout });
};

async function dailyTurnover(code: string) {
  const symbol = `A${code}`;
  const response = await fetcher(`${origin}/api/quote/${symbol}/days?page=1&perPage=10&pagination=true`, {
    headers: { "user-agent": "Mozilla/5.0", referer: `${origin}/quotes/${symbol}` },
  });
  if (!response.ok) throw new Error(`Daum daily HTTP ${response.status}`);
  const result = await response.json() as { data: Quote[] };
  if (!Array.isArray(result.data)) throw new Error("Invalid Daum daily response");
  return new Map(result.data.filter(row => row.symbolCode === symbol && row.exchangeCountry === "KOREA" &&
    /^\d{4}-\d{2}-\d{2} 00:00:00$/.test(row.date)).map(row => [row.date.slice(0, 10), row]));
}

function separateRegularTotal(row: Quote | undefined) {
  return row && [row.tradePrice, row.accTradeVolume, row.accTradePrice, row.totalAccTradeVolume, row.totalAccTradePrice]
    .every(value => Number.isSafeInteger(value) && value > 0) &&
    row.accTradeVolume === row.periodTradeVolume && row.accTradePrice === row.periodTradePrice &&
    row.totalAccTradeVolume >= row.accTradeVolume && row.totalAccTradePrice >= row.accTradePrice;
}

async function main() {
  const through = process.argv[2];
  const window = through && /^\d{4}-\d{2}-\d{2}$/.test(through) ? marketLiveTradingWindow(through) : null;
  const now = Date.now();
  if (!window || now < window.closeAt) throw new Error("완료된 KRX 거래일(YYYY-MM-DD)이 필요합니다.");
  const dates = recentSessions(through, 4);
  if (dates.length !== 4 || dates.some(date => krxCloseTime(date) !== "15:30")) {
    throw new Error("연속 4거래일의 KRX 15:30 정규장 자료가 필요합니다.");
  }
  const sectors = await readSectorPublication();
  const codes = [...new Set(Object.values(sectors?.snapshots ?? {}).flatMap(days => {
    const date = Object.keys(days).sort().findLast(day => day <= through);
    return date ? days[date].rows.filter(row => row.tradable !== false && codePattern.test(row.code)).map(row => row.code) : [];
  }))].sort();
  const sessions: ClosingActivityBackfill["sessions"] = dates.map(date => ({ date, rows: {} }));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(18, codes.length) }, async () => {
    while (next < codes.length) {
      const code = codes[next++];
      try {
        const [quotes, daily, chart] = await Promise.all([
          dailyTurnover(code),
          fetchKrxDailyObservations(code, through, fetcher, dates.length, 10),
          fetchNaverStockMinuteChart(code, { date: through, ...window, now }, AbortSignal.timeout(7000), fetcher),
        ]);
        const closes = new Map(daily.map(row => [row.date, row.close]));
        const qualified = dates.every((date, i) => {
          const quote = quotes.get(date);
          if (!quote || !separateRegularTotal(quote) || quote.tradePrice !== closes.get(date)) return false;
          if (i >= 2) return true;
          const key = date.replaceAll("-", "");
          const rows = i === 0 && chart.tradeBaseAt === key ? chart.priceInfos : i === 1 && chart.lastTradeBaseAt === key ? chart.lastPriceInfos : null;
          const print = Array.isArray(rows) ? rows.find(row => row?.localDateTime === `${key}153000`) : undefined;
          return quote.tradePrice === print?.currentPrice && quote.accTradeVolume === print?.accumulatedTradingVolume;
        });
        if (!qualified) continue;
        for (const day of sessions) {
          const quote = quotes.get(day.date)!;
          day.rows[code] = [quote.tradePrice, quote.accTradeVolume, quote.accTradePrice];
        }
      } catch { /* Omit series missing any of the required verification. */ }
    }
  }));
  const count = Object.keys(sessions[0].rows).length;
  if (!count) throw new Error("다음 정규장 거래대금과 KRX 종가·누적 거래량이 일치한 종목이 없습니다.");
  for (const day of sessions) day.rows = Object.fromEntries(Object.entries(day.rows).sort(([a], [b]) => a.localeCompare(b)));
  const result: ClosingActivityBackfill = {
    version: 1, exchange: "KRX", priceTime: "15:30 KST", source: closingActivityBackfillSource,
    collectedAt: new Date().toISOString(), volumeCheckedDates: dates.slice(0, 2), sessions,
  };
  await mkdir(dirname(closingActivityBackfillPath), { recursive: true });
  const temp = `${closingActivityBackfillPath}.${process.pid}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(result) + "\n", { flag: "wx" });
    await rename(temp, closingActivityBackfillPath);
  } finally { await rm(temp, { force: true }); }
  console.log(`${dates.at(-1)} ~ ${through} KRX 15:30 거래대금 · ${count}/${codes.length}종목`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
