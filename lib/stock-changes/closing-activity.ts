import { readMarketLiveClose, validMarketLiveClose } from "@/lib/sources/market-live-close";
import { readMarketLivePublication } from "@/lib/sources/market-live-publication";
import type { MarketLiveClosingSnapshot } from "@/lib/market/market-live";
import { positive } from "./rank";

const publishedCloses = new Map<string, MarketLiveClosingSnapshot>();

export function closingActivity(date: string, previous: string | undefined, now: Date) {
  if (!previous) return null;
  const available = (snapshot: MarketLiveClosingSnapshot | undefined) => {
    const verified = validMarketLiveClose(snapshot, date, previous);
    return verified && Date.parse(verified.collectedAt) <= now.getTime() ? verified : null;
  };
  if (process.env.VERCEL !== "1") {
    try {
      const local = available(readMarketLiveClose(date));
      if (local) return local;
    } catch { /* Continue to the published capture. */ }
  }
  try {
    const saved = publishedCloses.get(date);
    if (saved) return available(saved);
    const verified = available(readMarketLivePublication(date)?.closingSnapshot);
    if (verified) publishedCloses.set(date, verified);
    return verified;
  } catch { return null; }
}

export type ClosingTrades = ReadonlyMap<string, { price: number; turnover: number }>;

export function closingTurnovers(code: string, close: number | undefined, days: ClosingTrades[]) {
  const today = days[0]?.get(code);
  if (!today || today.price !== close) return {};
  const priorTurnovers = days.slice(1).flatMap(day => {
    const turnover = day.get(code)?.turnover;
    return positive(turnover) ? [turnover] : [];
  });
  return { turnover: today.turnover, priorTurnovers };
}
