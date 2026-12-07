import { percent, positive, finite } from "./rank";

export type Confirmation = {
  state: "confirmed" | "failed" | "missing";
  close: number | null;
  change: number | null;
  indexChange: number | null;
};

export function confirmWatch(
  base: number, quote: { close?: number; previous?: number; change: number | null } | undefined, indexChange: number | null,
): Confirmation {
  if (!quote || quote.previous !== base || !positive(quote.close) || !finite(quote.change)) {
    return { state: "missing", close: null, change: null, indexChange };
  }
  const change = percent(quote.close, base);
  const state = !finite(indexChange) ? "missing" : change > 0 && change > indexChange ? "confirmed" : "failed";
  return { state, close: quote.close, change, indexChange };
}
