import { requestKrxOpenApi } from "@/lib/sources/krx-openapi";
import { parseRadarQuotes, type KrxRadarQuote } from "./krx";
import type { RadarMarket } from "./model";

const quoteServices = { KOSPI: "sto/stk_bydd_trd", KOSDAQ: "sto/ksq_bydd_trd" } as const;
export const radarBenchmarkCodes = { KOSPI: "005930", KOSDAQ: "086520" } as const;

export async function fetchKrxRadarQuotes(market: RadarMarket, date: string, fetchImpl: typeof fetch = fetch) {
  const rows = await requestKrxOpenApi(quoteServices[market], date.replaceAll("-", ""), fetchImpl);
  return parseRadarQuotes(rows, market, date);
}

export function matchesKrxRadarBenchmark(market: RadarMarket, quotes: Record<string, KrxRadarQuote | null>, referenceClose: number | null | undefined): boolean {
  return referenceClose != null && referenceClose > 0 && quotes[radarBenchmarkCodes[market]]?.close === referenceClose;
}
