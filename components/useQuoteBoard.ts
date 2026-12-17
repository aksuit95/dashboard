"use client";

import { useEffect, useState } from "react";

const refreshIntervalMs = 60_000;
const refreshError = "시세를 갱신하지 못했습니다.";

export function useQuoteBoard<T>(
  url: string, isBoard: (value: unknown) => value is T,
  refreshDelay?: (data: T, now: number) => number,
) {
  const [board, setBoard] = useState<T | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let loading = false;
    let dueAt = 0;

    function schedule() {
      window.clearTimeout(timer);
      if (controller.signal.aborted || loading || document.hidden) return;
      const wait = dueAt - Date.now();
      if (wait > 0) timer = window.setTimeout(schedule, wait);
      else void load();
    }

    async function load() {
      loading = true;
      let delay = refreshIntervalMs;
      try {
        const response = await fetch(url, { signal: controller.signal });
        const payload: unknown = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || !isBoard(payload)) {
          setProblem(refreshError);
          return;
        }
        setBoard(payload);
        setProblem(null);
        if (refreshDelay) delay = refreshDelay(payload, Date.now());
      } catch {
        if (!controller.signal.aborted) setProblem(refreshError);
      } finally {
        loading = false;
        dueAt = Date.now() + delay;
        schedule();
      }
    }

    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [url, isBoard, refreshDelay]);

  return { board, problem };
}
