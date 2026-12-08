"use client";

import { useEffect, useState } from "react";

const refreshIntervalMs = 60_000;
const refreshError = "시세를 갱신하지 못했습니다.";

export function useQuoteBoard<T>(url: string, isBoard: (value: unknown) => value is T) {
  const [board, setBoard] = useState<T | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let latestRequest = 0;

    async function load() {
      if (document.hidden) return;
      const request = ++latestRequest;

      try {
        const response = await fetch(url);
        const payload: unknown = await response.json();
        if (request !== latestRequest) return;
        if (!response.ok || !isBoard(payload)) {
          setProblem(refreshError);
          return;
        }
        setBoard(payload);
        setProblem(null);
      } catch {
        if (request === latestRequest) setProblem(refreshError);
      }
    }

    void load();
    const timer = window.setInterval(() => void load(), refreshIntervalMs);
    return () => {
      window.clearInterval(timer);
      latestRequest++;
    };
  }, [url, isBoard]);

  return { board, problem };
}
