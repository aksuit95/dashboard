"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { MarketLiveResponse } from "@/lib/market/market-live";
import { marketLiveRefreshDelay } from "@/lib/market/market-live-refresh";
import {
  readMarketLiveSurgeHistory, saveMarketLiveSurgeHistory, updateMarketLiveSurge, type MarketLiveSurge,
} from "@/lib/market/market-live-surge";

const MarketLiveContext = createContext<{
  board: MarketLiveResponse | null;
  nowSurge: MarketLiveSurge | null;
  failed: boolean;
  refreshing: boolean;
  refresh: () => void;
} | null>(null);

export function MarketLiveProvider({ children }: { children: ReactNode }) {
  const onMarketPage = usePathname() === "/market-live";
  const [board, setBoard] = useState<MarketLiveResponse | null>(null);
  const [nowSurge, setNowSurge] = useState<MarketLiveSurge | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const refresh = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!onMarketPage) return;
    let active = true;
    let timer: number | undefined;
    let pending: AbortController | null = null;
    let dueAt = 0;
    const history = readMarketLiveSurgeHistory();

    function schedule() {
      window.clearTimeout(timer);
      if (!active || pending || document.hidden) return;
      const wait = dueAt - Date.now();
      if (wait > 0) timer = window.setTimeout(schedule, wait);
      else void load();
    }

    async function load() {
      if (!active || pending || document.hidden) return;
      window.clearTimeout(timer);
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
        const now = Date.now();
        dueAt = now + Math.max(1000, marketLiveRefreshDelay(value, now) || 60_000);
      } catch {
        if (active) setFailed(true);
        dueAt = Date.now() + 60_000;
      } finally {
        pending = null;
        if (active) {
          setRefreshing(false);
          schedule();
        }
      }
    }

    refresh.current = () => void load();
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      active = false;
      window.clearTimeout(timer);
      pending?.abort();
      document.removeEventListener("visibilitychange", schedule);
      refresh.current = () => undefined;
    };
  }, [onMarketPage]);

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
