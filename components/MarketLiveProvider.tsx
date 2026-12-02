"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { MARKET_LIVE_POLL_MS, type MarketLiveResponse } from "@/lib/market/market-live";
import { resolveMarketLiveSession } from "@/lib/market/market-live-session";
import {
  readMarketLiveSurgeHistory, saveMarketLiveSurgeHistory, updateMarketLiveSurge, type MarketLiveSurge,
} from "@/lib/market/market-live-surge";

const visitKey = "market-live:visited";
const idlePollMs = 60_000;

const MarketLiveContext = createContext<{
  board: MarketLiveResponse | null;
  nowSurge: MarketLiveSurge | null;
  failed: boolean;
  refreshing: boolean;
  refresh: () => void;
} | null>(null);

export function MarketLiveProvider({ children }: { children: ReactNode }) {
  const onMarketPage = usePathname() === "/market-live";
  const [enabled, setEnabled] = useState(onMarketPage);
  const [board, setBoard] = useState<MarketLiveResponse | null>(null);
  const [nowSurge, setNowSurge] = useState<MarketLiveSurge | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const onMarketPageRef = useRef(onMarketPage);
  const refresh = useRef<() => void>(() => undefined);

  useEffect(() => {
    const returningToMarket = onMarketPage && !onMarketPageRef.current;
    onMarketPageRef.current = onMarketPage;
    if (onMarketPage) setEnabled(true);

    try {
      if (onMarketPage) sessionStorage.setItem(visitKey, "1");
      else if (sessionStorage.getItem(visitKey) === "1") setEnabled(true);
    } catch {
      // The provider remains active across routes if browser storage is unavailable.
    }

    if (returningToMarket) refresh.current();
  }, [onMarketPage]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number | undefined;
    let pending: AbortController | null = null;
    let delay = MARKET_LIVE_POLL_MS;
    const history = readMarketLiveSurgeHistory();

    async function load() {
      window.clearTimeout(timer);
      if (!active || document.hidden || pending) return;
      if (!onMarketPageRef.current && resolveMarketLiveSession(Date.now()).state !== "open") {
        timer = window.setTimeout(load, idlePollMs);
        return;
      }

      const controller = new AbortController();
      pending = controller;
      setRefreshing(true);
      try {
        const response = await fetch("/api/market-live", { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const value: MarketLiveResponse = await response.json();
        if (!active) return;
        setBoard(value);
        const previousCollection = history.collectedAt;
        setNowSurge(updateMarketLiveSurge(history, value));
        if (history.collectedAt !== previousCollection) saveMarketLiveSurgeHistory(history);
        setFailed(false);
        delay = value.state === "open" || value.state === "auction" ? MARKET_LIVE_POLL_MS : idlePollMs;
      } catch {
        if (active) setFailed(true);
      } finally {
        pending = null;
        if (active) {
          setRefreshing(false);
          if (!document.hidden) timer = window.setTimeout(load, delay);
        }
      }
    }

    function onVisibility() {
      if (document.hidden) window.clearTimeout(timer);
      else void load();
    }

    refresh.current = () => void load();
    document.addEventListener("visibilitychange", onVisibility);
    void load();
    return () => {
      active = false;
      window.clearTimeout(timer);
      pending?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
      refresh.current = () => undefined;
    };
  }, [enabled]);

  return (
    <MarketLiveContext.Provider value={{ board, nowSurge, failed, refreshing, refresh: () => refresh.current() }}>
      {children}
    </MarketLiveContext.Provider>
  );
}

export function useMarketLiveBoard() {
  const value = useContext(MarketLiveContext);
  if (!value) throw new Error("MarketLiveBoard must be rendered inside MarketLiveProvider");
  return value;
}
