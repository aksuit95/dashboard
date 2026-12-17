import { readFileSync } from "node:fs";
import type { MarketLiveClosingSnapshot } from "@/lib/market/market-live";
import { readMarketLivePublication } from "./market-live-publication";

let closes: Record<string, MarketLiveClosingSnapshot> | undefined;

// Callers still validate the requested date, baseline, collection time and KRX basis.
export function publishedClosingSnapshot(date: string) {
  if (process.env.VERCEL !== "1" || process.env.NODE_ENV !== "production") {
    return readMarketLivePublication(date)?.closingSnapshot;
  }
  closes ??= JSON.parse(readFileSync(".dashboard-build/krx-closes.json", "utf8")) as Record<string, MarketLiveClosingSnapshot>;
  return closes[date];
}
