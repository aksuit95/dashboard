import { signed } from "@/lib/stock-changes/rank";
import { performanceStatus, sectorPerformanceColumns, type RecommendationPerformance } from "@/lib/stock-changes/recommendation-performance";
import type { SectorLeadership } from "@/lib/stock-changes/sector-leadership";

export function SectorPerformance({ leadership, performance }: {
  leadership: SectorLeadership; performance: RecommendationPerformance | null;
}) {
  if (!leadership.leaders.length) return null;

  return <section aria-labelledby="sector-performance-title" className="mb-4 rounded-xl border border-white/10 bg-[#151a22] p-4">
    <h2 id="sector-performance-title" className="font-semibold">주도 섹터 선정 후 등락률</h2>
    <p className="mt-1 text-xs text-zinc-400">선정일 비교에 쓰인 구성 종목을 고정합니다. 선정일 KRX 정규장 15:30 종가 대비 종목별 등락률의 중앙값입니다.</p>
    {performance ? <>
      <div className="mt-3 overflow-x-auto">
        <table aria-labelledby="sector-performance-title" className="w-full min-w-[30rem] text-left text-xs tabular-nums">
          <thead className="text-zinc-400">
            <tr>
              <th scope="col" className="pb-2 pr-3">섹터</th>
              {sectorPerformanceColumns.map(({ key, label }) => <th key={key} scope="col" className="pb-2 pr-3 font-medium">
                {label}
                {performance.targets[key] && <span className="block text-[11px]">{performance.targets[key]}</span>}
              </th>)}
            </tr>
          </thead>
          <tbody>
            {leadership.leaders.map(row => {
              const sector = performance.bySector.get(row.sector);
              return <tr key={row.sector} className="border-t border-white/10">
                <th scope="row" className="py-2 pr-3 font-medium text-zinc-100">{row.sector}</th>
                {sectorPerformanceColumns.map(({ key }) => {
                  if (!sector) return <td key={key} className="py-2 pr-3 text-zinc-400">기준 종목 미확인</td>;
                  const result = sector.periods[key];
                  const target = performance.targets[key];
                  const completed = target !== null && target <= performance.asOf;
                  return <td key={key} className="py-2 pr-3">
                    {result.median === null ? <span className="text-zinc-400">
                      {completed ? "종가 자료 부족" : performanceStatus(key, leadership.date, performance)}
                    </span> :
                      <span className={result.median > 0 ? "text-rose-300" : result.median < 0 ? "text-sky-300" : "text-zinc-200"}>
                        {signed(result.median)}
                      </span>}
                    {completed && <span className="block text-[11px] text-zinc-400">
                      {result.count}/{sector.total}종목{result.median !== null && ` · 상승 ${result.up}`}
                    </span>}
                  </td>;
                })}
              </tr>;
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-zinc-400">확정 종가를 두 날짜 모두 확인한 종목이 5개 이상이고 선정일 비교 종목의 70% 이상일 때 집계합니다.</p>
    </> : <p role="status" className="mt-2 text-sm text-zinc-400">성과 기준 거래일을 확인할 수 없습니다.</p>}
  </section>;
}
