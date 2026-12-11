import type { MinerviniUniverse } from "@/config/minervini";
import type { AppDatabase } from "@/lib/db/client";
import type { InvestorBoard } from "./investor-flow";
import { indexParams } from "./investor-flow";
import { loadTossInvestorFlows, loadTossMarketFlow, type TossMarketFlow, type TossStockFlow } from "./toss-investor-flow";
import { createInvestorKrxWebQuery } from "./investor-flow-krx-web";
import { parseMarketTurnover } from "@/lib/market/market-turnover";

type MarketTurnover = { turnover?: ReturnType<typeof parseMarketTurnover>; turnoverCollectedAt?: string | null };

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
    const spec = indexParams[universe], dates = data.points.map(point => point.date.replaceAll("-", ""));
    const wanted = new Set(data.points.map(point => point.date));
    let prices: { date: string; value: number }[] = [], priceError: string | null = null;
    let turnover = previous?.turnover?.filter(point => wanted.has(point.date)) ?? [];
    let turnoverError: string | null = null, turnoverCollectedAt = previous?.turnoverCollectedAt ?? null;
    try {
      if (!board.equity) throw new Error(board.equityError ?? "네이버 KRX 지수 이력 없음");
      const marketPrices = board.equity.prices.filter(point => wanted.has(point.date));
      const found = new Set(marketPrices.map(point => point.date));
      if (marketPrices.at(-1)?.date !== board.asOf || marketPrices.length !== found.size ||
          [...wanted].some(day => !found.has(day))) throw new Error("수급 거래일의 네이버 KRX 지수 종가 누락");
      prices = marketPrices;
    } catch (error) { priceError = error instanceof Error ? error.message : "네이버 KRX 지수 이력 조회 실패"; }

    // Market turnover is a separate KRX series and its availability does not gate the flow snapshot.
    try {
      const query = createInvestorKrxWebQuery();
      const result = await query("MDCSTAT00301", { indIdx: spec.indIdx, indIdx2: spec.indIdx2, marketIndex: data.market, strtDd: dates[0], endDd: board.asOf.replaceAll("-", ""), sessionDates: JSON.stringify(dates) });
      const latest = parseMarketTurnover(result, board.asOf).filter(point => wanted.has(point.date));
      if (latest.length !== wanted.size) throw new Error("수급 거래일의 KRX 거래대금 누락");
      turnover = latest;
      turnoverCollectedAt = new Date().toISOString();
    } catch (error) { turnoverError = error instanceof Error ? error.message : "거래대금 조회 실패"; }
    return { ...data, prices, priceError, turnover, turnoverError, turnoverCollectedAt };
  }
  if (!board.equity) throw new Error(board.equityError ?? "기준일 KRX 구성종목 조회 실패");
  const saved = db.prepare(`SELECT toss FROM investor_flow_daily_snapshots
    WHERE as_of = ? AND universe = ? AND view = 'stocks'`).get(board.asOf, universe) as { toss: string | null } | undefined;
  const previous = saved?.toss ? JSON.parse(saved.toss) as TossStockFlow : undefined;
  return loadTossInvestorFlows(universe, view, board.asOf, board.equity.stocks, fetch, previous);
}
