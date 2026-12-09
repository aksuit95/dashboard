import { signed } from "@/lib/stock-changes/rank";
import type { RecommendationPeriod } from "@/lib/stock-changes/recommendations";
import { sectorLeadershipUniverse, type SectorLeadership } from "@/lib/stock-changes/sector-leadership";

export function SectorLeaders({ data, period = "1" }: { data?: SectorLeadership | null; period?: RecommendationPeriod }) {
  const weekly = period === "5";
  return <section aria-labelledby="leading-sectors" className="mb-4 rounded-xl border border-white/10 bg-[#151a22] px-4 py-3.5">
    <h2 id="leading-sectors" className="font-semibold text-zinc-100">{weekly ? "5거래일 주도 섹터" : "주도 섹터"}</h2>
    {data ? <>
      <p className="mt-1 text-xs text-zinc-400">
        {sectorLeadershipUniverse} · {data.previous} → {data.date} · KRX 정규장 15:30 KST · 종가 비교 {data.compared}/{data.members}종목
      </p>
      {data.leaders.length > 0 ? <div className="mt-3 overflow-x-auto">
        <table aria-labelledby="leading-sectors" className="w-full min-w-[40rem] text-left text-xs tabular-nums">
          <thead className="text-zinc-400">
            <tr>
              <th scope="col" className="pb-2 pr-2 font-medium">섹터</th>
              <th scope="col" className="pb-2 pr-2 font-medium">주도 점수</th>
              <th scope="col" className="pb-2 pr-2 font-medium">등락률 중앙값</th>
              <th scope="col" className="pb-2 pr-2 font-medium">시장 대비</th>
              <th scope="col" className="pb-2 pr-2 font-medium">상승 종목</th>
              <th scope="col" className="pb-2 pr-2 font-medium">거래대금</th>
              <th scope="col" className="pb-2 pr-2 font-medium">레이더 변화</th>
            </tr>
          </thead>
          <tbody>
            {data.leaders.map((row, index) => <tr key={row.sector} className="border-t border-white/10">
              <th scope="row" className="py-2 pr-2 font-medium text-zinc-100"><span className="mr-2 text-zinc-400">{index + 1}</span>{row.sector}</th>
              <td className="py-2 pr-2 font-semibold text-zinc-100">{row.score.toFixed(1)}점</td>
              <td className="py-2 pr-2 text-rose-300">{signed(row.move)}</td>
              <td className="py-2 pr-2 text-rose-300">{signed(row.relativeMove, "%p")}</td>
              <td className="py-2 pr-2 text-zinc-200" title={`분류 대상 ${row.members}종목`}>{row.rising}/{row.compared}</td>
              <td className="py-2 pr-2 text-zinc-200" title={`${weekly ? "기준일과 5거래일 전" : "두 거래일"} 거래대금 비교 ${row.turnoverCompared}/${row.compared}종목`}>
                {row.turnoverMultiple === null ? "자료 부족" : `${row.turnoverMultiple.toFixed(2)}배`}
              </td>
              <td className={`py-2 pr-2 ${row.radarChange > 0 ? "text-rose-300" : row.radarChange < 0 ? "text-sky-300" : "text-zinc-200"}`}>
                {signed(row.radarChange, "점")}
              </td>
            </tr>)}
          </tbody>
        </table>
      </div> : <p className="mt-3 text-sm text-zinc-300">{weekly ? "이 기간에" : "이 거래일에는"} 주도 조건을 충족한 섹터가 없습니다.</p>}
      <details className="mt-2 text-xs leading-relaxed text-zinc-400">
        <summary className="cursor-pointer text-zinc-300 hover:underline">주도 섹터 산정 기준</summary>
        <p className="mt-2">종가를 비교할 수 있는 종목이 5개 이상이고 섹터 구성의 70% 이상이어야 합니다. 등락률 중앙값이 양수이고, 상승 종목이 60% 이상이며, 각 소속 시장의 편입 종목 중앙값을 0.25%p 이상 앞선 섹터를 표시합니다.</p>
        <p className="mt-1">시장 대비 강도 35점, 상승 확산 35점, 거래대금 증가 20점, 레이더 점수 개선 10점 만점입니다. 거래대금은 두 날의 확정값을 대조할 수 있는 종목의 {weekly ? "5거래일 전" : "전일"} 대비 배수 중앙값입니다. 비교 가능한 종목이 4개 또는 비교 종목의 60%에 미달하면 거래대금 가점을 유보합니다. 레이더 변화는 매수·매도 조건을 충족한 종목의 점수 변화 합계를 섹터 종가 비교 종목 수로 나눈 값입니다.</p>
        <p className="mt-1">편입·분류 자료 기준일 · 코스피200 {data.classifications.kospi200} · 코스닥150 {data.classifications.kosdaq150}</p>
      </details>
    </> : <p className="mt-2 text-sm text-zinc-300">주도 섹터를 계산할 수 있는 분류와 두 거래일의 KRX 종가 자료를 확인 중입니다.</p>}
  </section>;
}
