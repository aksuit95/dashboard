import { DataFreshness } from "@/components/DataFreshness";
import { ValueInvestingScreener, ValueUniverseNav } from "@/components/ValueInvestingScreener";
import { readValueScreenBoard } from "@/lib/value-investing/board";
import { buildValueScreen, screenOptions, type ScreenParams } from "@/lib/value-investing/screen";
import { valueMarketDate } from "@/lib/value-investing/source";

export const dynamic = "force-dynamic";

export default async function ValueInvestingPage({ searchParams }: { searchParams: Promise<ScreenParams> }) {
  const parsed = screenOptions(await searchParams);
  const options = parsed.view ? { ...parsed, basis: "ttm" as const } : parsed;
  const latestDate = (() => { try { return valueMarketDate(); } catch { return null; } })();
  const { board, marketDate, previousSelection } = await readValueScreenBoard(options.universe, latestDate, options.view === "selected");
  const screen = board && buildValueScreen(board, options, marketDate);
  const priceDate = board?.stocks.some(({ data }) => data.market?.date === board.marketDate) ? board.marketDate : null;
  const basisDetail = `KRX 정규장 15:30 KST 종가${previousSelection ? " · 직전 선별 결과" :
    marketDate && priceDate !== marketDate ? ` · ${marketDate} 종가 미반영` : ""}`;
  const freshness = <DataFreshness basis={priceDate} updatedAt={board?.publishedAt}
    basisDetail={basisDetail} updateDetail={previousSelection ? `국고채 10년 수익률 기준 ${marketDate}` :
      board ? "스크리너 저장본 갱신" : undefined} />;
  return board && screen
      ? <ValueInvestingScreener key={`${options.universe ?? "research"}:${options.sector}`} rows={screen.rows} options={options} reportDate={screen.period}
          freshness={freshness} rate={screen.rate} membership={board.membership} />
      : <div><h1 className="mb-3 text-xl font-semibold">가치투자 스크리너</h1>
          {freshness}
          <ValueUniverseNav options={options} />
          <p className="mt-2 rounded-xl border border-white/10 p-5 text-sm text-zinc-400">저장된 스크리너 자료를 불러올 수 없습니다.</p>
        </div>;
}
