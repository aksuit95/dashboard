import { loadRankingSummary } from "@/lib/stock-changes/ranking-performance";
import { loadContrarianSummary } from "@/lib/stock-changes/contrarian-performance";
import type { RecommendationPeriod } from "@/lib/stock-changes/recommendations";
import { signed } from "@/lib/stock-changes/rank";
import { sectorPerformanceColumns } from "@/lib/stock-changes/recommendation-performance";

export async function RankingPerformanceSummary({ period }: { period: RecommendationPeriod }) {
  const [summary, contrarian] = await Promise.all([
    loadRankingSummary(period).catch(() => null),
    period === "5" ? null : loadContrarianSummary().catch(() => null),
  ]);
  const title = period === "5" ? "5거래일 매수·매도 전체 성과" : "하루 매수·매도 전체 성과";
  return <section aria-label={title} className="mb-4 rounded-xl border border-white/10 bg-[#151a22] p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h2 className="font-semibold">{title}</h2>
      {summary && <p className="text-xs text-zinc-400">{summary.buy.from} ~ {summary.buy.through} · 저장 {summary.days}거래일</p>}
    </div>
    {!summary ? <p className="mt-2 text-sm text-zinc-400">전체 기간 성과 자료를 확인하는 중입니다.</p> : <>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[32rem] text-left text-xs tabular-nums">
          <thead className="text-zinc-400">
            <tr>
              <th scope="col" className="pb-2 pr-3 font-medium">후보</th>
              {sectorPerformanceColumns.map(({ key, label }) => <th key={key} scope="col" className="pb-2 pr-3 font-medium">{label}</th>)}
            </tr>
          </thead>
          <tbody>
          {[
            { id: "buy", label: "매수 후보", data: summary.buy, color: "text-rose-300" },
            { id: "sell", label: "매도 후보", data: summary.sell, color: "text-sky-300" },
            ...(contrarian ? [{ id: "contrarian", label: "역발상 매수", data: contrarian, color: "text-amber-200" }] : []),
            ...(summary.weeklyBuy ? [{ id: "weeklyBuy", label: "역발상 매수", data: summary.weeklyBuy, color: "text-amber-200" }] : []),
            ...(summary.weeklySell ? [{ id: "weeklySell", label: "역발상 매도", data: summary.weeklySell, color: "text-violet-200" }] : []),
          ].map(({ id, label, data, color }) => {
            return <tr key={id} className="border-t border-white/10 align-top">
              <th scope="row" className="py-3 pr-3">
                <span className={color}>{label}</span>
                <span className="mt-1 block font-normal text-zinc-400">추천 {data.total}건</span>
                {id === "contrarian" && <span className="block text-[11px] font-normal text-zinc-500">하루 순위 기반</span>}
              </th>
              {data.periods.map(result => <td key={result.key} className="py-3 pr-3">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <div><span className="text-zinc-400">평균 </span>
                    <strong className={`text-base ${result.mean === null || result.mean === 0 ? "text-zinc-200" : result.mean > 0 ? "text-rose-300" : "text-sky-300"}`}>{result.mean === null ? "—" : signed(result.mean)}</strong>
                  </div>
                  <div><span className="text-zinc-400">승률 </span>
                    <strong className="text-base text-zinc-100">{result.winRate === null ? "—" : `${result.winRate.toFixed(1)}%`}</strong>
                  </div>
                </div>
                <p className="mt-1 text-zinc-400">{id === "sell" || id === "weeklySell" ? "하락" : "상승"} {result.wins}/{result.count}건 · 평가 {result.count}/{data.total}건</p>
                {(result.pending > 0 || result.missing > 0) && <p className="mt-1 text-[11px] text-zinc-500">
                  {result.pending > 0 && `대기 ${result.pending}건`}{result.pending > 0 && result.missing > 0 && " · "}{result.missing > 0 && `결측 ${result.missing}건`}
                </p>}
              </td>)}
            </tr>;
          })}
          </tbody>
        </table>
      </div>
      {period === "5" && <p className="mt-2 text-[11px] text-zinc-400">역발상 매수·매도는 5거래일 순위 기준 · 과거 복원분은 사후 확보한 수급 이력 중 추천일까지의 값으로 계산</p>}
      <p className="mt-2 text-[11px] leading-5 text-zinc-400">추천일 KRX 15:30 종가 기준 · 다음 거래일 종가부터 예측 성과 평가 · 추천 건별 평균 주가 수익률 · 매수는 상승, 매도는 하락 시 승리 · 가격 기준일 {summary.buy.asOf}{summary.reconstructed > 0 && ` · 복원 순위 ${summary.reconstructed}일 포함`}</p>
    </>}
  </section>;
}
