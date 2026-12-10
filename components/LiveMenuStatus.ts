"use client";

import { createContext, useContext, useEffect } from "react";
import { MARKET_LIVE_STALE_MS } from "@/lib/market/market-live";

export type QuoteMenu = "/proxy" | "/futures" | "/single-stock";

export const LiveMenuReporter = createContext<((href: QuoteMenu, until: number) => void) | null>(null);

export function useReportLiveMenu(href: QuoteMenu, until: number) {
  const report = useContext(LiveMenuReporter);
  useEffect(() => { report?.(href, until); }, [report, href, until]);
  useEffect(() => () => report?.(href, 0), [report, href]);
}

export function liveQuoteUntil(
  timestamp: string | number | null | undefined,
  receivedAt: number,
  freshnessMs = MARKET_LIVE_STALE_MS,
) {
  const quoteAt = typeof timestamp === "number" ? timestamp : Date.parse(timestamp ?? "");
  return Number.isFinite(quoteAt) && quoteAt <= receivedAt + 10_000 ? quoteAt + freshnessMs : 0;
}
