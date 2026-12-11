import type { MinerviniUniverse } from "@/config/minervini";
import type { AppDatabase } from "@/lib/db/client";
import type { InvestorBoard } from "./investor-flow";
import { loadTossInvestorFlows, loadTossMarketFlow, type TossMarketFlow, type TossStockFlow } from "./toss-investor-flow";
import { fetchNaverKrxIndexCloseTurnover } from "./naver-market-live";

export type MarketTurnoverPoint = { date: string; value: number; source?: "NAVER_KRX_CLOSE" | "KRX_CLOSE_REPORT"; sourceUrl?: string };
type MarketTurnover = { turnover?: MarketTurnoverPoint[]; turnoverError?: string | null; turnoverCollectedAt?: string | null };
export type MarketFlowWithTurnover = TossMarketFlow & MarketTurnover;

export function appendInvestorTurnover<T extends MarketFlowWithTurnover>(data: T, point: MarketTurnoverPoint) {
  const dates = new Set(data.points.map(row => row.date));
  if (point.date !== data.asOf || !dates.has(point.date) || !Number.isSafeInteger(point.value) || point.value <= 0) {
    throw new Error(`${data.market} 시장 거래대금 기준일·금액 불일치`);
  }
  const turnover = (data.turnover ?? []).filter(row => dates.has(row.date) && row.date !== point.date);
  turnover.push(point);
  return { ...data, turnover, turnoverError: null, turnoverCollectedAt: new Date().toISOString() };
}

export async function refreshInvestorTurnover<T extends MarketFlowWithTurnover>(data: T, board: InvestorBoard): Promise<T & MarketTurnover> {
  try {
    const close = board.equity?.prices.find(point => point.date === data.asOf)?.value;
    if (board.asOf !== data.asOf || !close) throw new Error(`${data.market} 네이버 KRX 지수 종가 미확인`);
    const value = await fetchNaverKrxIndexCloseTurnover(data.market, data.asOf, close);
    return appendInvestorTurnover(data, { date: data.asOf, value, source: "NAVER_KRX_CLOSE" });
  } catch (error) {
    const turnoverError = error instanceof Error ? error.message : "거래대금 조회 실패";
    return { ...data, turnoverError };
  }
}

/** Called only by the scheduled daily collector. */
export async function collectInvestorToss(db: AppDatabase, universe: MinerviniUniverse, view: InvestorBoard["view"], board: InvestorBoard) {
  if (view === "index") {
    // Published snapshots are restored on fresh scheduled runners before collection.
    const rows = db.prepare(`SELECT toss FROM investor_flow_daily_snapshots
      WHERE universe = ? AND view = 'index' AND as_of < ? AND toss IS NOT NULL
      ORDER BY as_of DESC`).all(universe, board.asOf) as { toss: string }[];
    let previous: (TossMarketFlow & MarketTurnover) | undefined;
    for (const row of rows) {
      try {
        const candidate = JSON.parse(row.toss) as TossMarketFlow & MarketTurnover;
        if (Array.isArray(candidate.points) && candidate.points.at(-1)?.date === candidate.asOf) { previous = candidate; break; }
      } catch { /* Ignore unusable older snapshots. */ }
    }
    const data = await loadTossMarketFlow(universe, board.asOf, fetch, previous);
    const wanted = new Set(data.points.map(point => point.date));
    let prices: { date: string; value: number }[] = [], priceError: string | null = null;
    const turnover = previous?.turnover?.filter(point => wanted.has(point.date)) ?? [];
    const turnoverCollectedAt = previous?.turnoverCollectedAt ?? null;
    try {
      if (!board.equity) throw new Error(board.equityError ?? "네이버 KRX 지수 이력 없음");
      const marketPrices = board.equity.prices.filter(point => wanted.has(point.date));
      const found = new Set(marketPrices.map(point => point.date));
      if (marketPrices.at(-1)?.date !== board.asOf || marketPrices.length !== found.size ||
          [...wanted].some(day => !found.has(day))) throw new Error("수급 거래일의 네이버 KRX 지수 종가 누락");
      prices = marketPrices;
    } catch (error) { priceError = error instanceof Error ? error.message : "네이버 KRX 지수 이력 조회 실패"; }

    return refreshInvestorTurnover({ ...data, prices, priceError, turnover, turnoverCollectedAt }, board);
  }
  if (!board.equity) throw new Error(board.equityError ?? "기준일 KRX 구성종목 조회 실패");
  const saved = db.prepare(`SELECT toss FROM investor_flow_daily_snapshots
    WHERE as_of = ? AND universe = ? AND view = 'stocks'`).get(board.asOf, universe) as { toss: string | null } | undefined;
  const previous = saved?.toss ? JSON.parse(saved.toss) as TossStockFlow : undefined;
  return loadTossInvestorFlows(universe, view, board.asOf, board.equity.stocks, fetch, previous);
}
