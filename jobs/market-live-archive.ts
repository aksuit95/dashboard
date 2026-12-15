import { setTimeout as sleep } from "node:timers/promises";
import { localDate } from "@/lib/market/market-hours";
import { recordMarketLiveArchive } from "@/lib/sources/market-live-archive";
import { exportMarketLivePublication } from "@/lib/sources/market-live-publication";
import { collectMarketLiveClosingSnapshot, marketLiveTradingWindow } from "@/lib/sources/market-live";
import { readMarketLiveClose, saveMarketLiveClose, withinClosingCapture } from "@/lib/sources/market-live-close";
import { MARKET_LIVE_POLL_MS, type MarketLiveClosingSnapshot } from "@/lib/market/market-live";

const minute = 60_000;
const captureOffset = 8_000;
const nextCapture = (time: number) => (Math.floor((time - captureOffset) / minute) + 1) * minute + captureOffset;

async function captureClose(date: string, closeAt: number) {
  if (readMarketLiveClose(date)) return;
  const stocks = new Map<string, MarketLiveClosingSnapshot["stocks"][number]>();
  let latest: MarketLiveClosingSnapshot | undefined;
  for (const offset of [60_000, 105_000, 170_000, 240_000]) {
    const delay = Math.max(0, closeAt + offset - Date.now());
    if (!withinClosingCapture(Date.now() + delay, closeAt)) break;
    if (delay) await sleep(delay);
    const result = await collectMarketLiveClosingSnapshot(new Set(stocks.keys())).catch(() => null);
    const snapshot = result?.snapshot;
    if (snapshot?.date !== date) continue;
    latest = snapshot;
    for (const stock of snapshot.stocks) stocks.set(stock.code, stock);
    if (stocks.size === result?.total) break;
  }
  if (latest) {
    saveMarketLiveClose({ ...latest, stocks: [...stocks.values()].sort((a, b) => a.code.localeCompare(b.code)) });
    console.log(`${latest.collectedAt} KRX 15:30 종가·누적 거래량 교차검증 거래대금 저장 · ${date} · ${stocks.size}종목`);
  } else {
    console.error(`${new Date().toISOString()} KRX 15:30 검증 거래대금 없음 · ${date}`);
  }
}

async function main() {
  const exportIndex = process.argv.indexOf("--export");
  if (exportIndex !== -1) {
    const directory = process.argv[exportIndex + 1];
    if (!directory) throw new Error("--export에 내보낼 폴더가 필요합니다.");
    const file = await exportMarketLivePublication(directory);
    if (file) console.log(file);
    return;
  }
  if (!process.argv.includes("--watch")) {
    const result = await recordMarketLiveArchive();
    console.log(JSON.stringify(result));
    if (result.status === "missing") process.exitCode = 1;
    return;
  }

  const now = Date.now();
  const date = localDate(now);
  const window = marketLiveTradingWindow(date);
  if (!window || (now >= window.closeAt && !withinClosingCapture(now, window.closeAt))) return;
  if (now < window.openAt + captureOffset) await sleep(window.openAt + captureOffset - now);

  let lastError: string | null = null;
  let lastReport = 0;
  while (Date.now() < window.closeAt) {
    const now = Date.now();
    const minuteStart = Math.floor(now / minute) * minute;
    const minuteEnd = Math.min(minuteStart + minute, window.closeAt);
    let error: string | null = null;
    const attempts = minuteStart < window.openAt + 5 * minute ? 6 : 2;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt && Date.now() >= minuteEnd) break;
      try {
        const result = await recordMarketLiveArchive({ now: Date.now() });
        if (result.status === "skipped") break;
        error = result.status === "missing" ? result.reason : null;
        if (result.status === "recorded" && (now - lastReport >= 15 * minute || lastError != null || attempt > 0)) {
          console.log(`${result.collectedAt} 섹터 기록 저장 · ${result.date} KRX · ${result.stocks}종목`);
          lastReport = now;
        }
      } catch (failure) {
        error = failure instanceof Error ? failure.message : "섹터 기록 수집 실패";
      }
      if (!error || attempt + 1 >= attempts || Date.now() + MARKET_LIVE_POLL_MS >= minuteEnd) break;
      await sleep(MARKET_LIVE_POLL_MS);
    }
    if (error) console.error(`${new Date(minuteStart).toISOString()} KRX 분봉 수집 실패 · ${error}`);
    lastError = error;

    const after = Date.now();
    const next = nextCapture(after);
    const firstSkipped = nextCapture(now);
    if (firstSkipped < Math.min(next, window.closeAt)) {
      const skipped = Math.ceil((Math.min(next, window.closeAt) - firstSkipped) / minute);
      console.error(`${new Date(firstSkipped - captureOffset).toISOString()} KRX 분봉 수집 일정 지연 · ${skipped}분`);
    }
    if (next >= window.closeAt) break;
    await sleep(next - after);
  }
  try {
    await captureClose(date, window.closeAt);
  } catch (failure) {
    console.error(`${new Date().toISOString()} KRX 마감 거래대금 저장 실패`, failure);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
