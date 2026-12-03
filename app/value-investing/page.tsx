import { ValueInvestingScreener, ValueUniverseNav } from "@/components/ValueInvestingScreener";
import { readValueBoard } from "@/lib/value-investing/board";
import { buildValueScreen, screenOptions, type ScreenParams } from "@/lib/value-investing/screen";
import { valueMarketDate } from "@/lib/value-investing/source";

export const dynamic = "force-dynamic";

export default async function ValueInvestingPage({ searchParams }: { searchParams: Promise<ScreenParams> }) {
  const parsed = screenOptions(await searchParams);
  const options = parsed.view ? { ...parsed, basis: "ttm" as const } : parsed;
  const marketDate = (() => { try { return valueMarketDate(); } catch { return null; } })();
  const board = await readValueBoard(options.universe).catch(() => null);
  const screen = board && buildValueScreen(board, options, marketDate);
  return board && screen
      ? <ValueInvestingScreener key={`${options.universe ?? "research"}:${options.sector}`} rows={screen.rows} options={options} reportDate={screen.period}
          expectedDate={marketDate} storedDate={board.marketDate} rate={screen.rate} membership={board.membership} />
      : <div><h1 className="mb-3 text-xl font-semibold">가치투자 스크리너</h1>
          <ValueUniverseNav options={options} />
          <p className="mt-2 rounded-xl border border-white/10 p-5 text-sm text-zinc-400">저장된 스크리너 자료를 불러올 수 없습니다.</p>
        </div>;
}
