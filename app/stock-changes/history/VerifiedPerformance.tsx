import { StockChartButton } from "@/components/StockChartProvider";
import { krxCloseAt, krxCloseTime } from "@/config/market-calendar";
import { median, signed } from "@/lib/stock-changes/rank";
import type { loadVerificationReport } from "@/lib/stock-changes/verification-report";
import { verificationHorizons as horizons } from "@/lib/stock-changes/verified-performance";

type Report = Awaited<ReturnType<typeof loadVerificationReport>>;
type Selected = NonNullable<Report["selected"]>;

const sides = [{ key: "buy", label: "매수" }, { key: "sell", label: "매도" }] as const;
const marketNames = { KOSPI: "코스피", KOSDAQ: "코스닥" };
const seoulTime = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const readableNumber = new Intl.NumberFormat("ko-KR");

function RelativeReturn({ value }: { value: number }) {
  const color = value > 0 ? "text-rose-300" : value < 0 ? "text-sky-300" : "text-zinc-200";
  return <span className={`font-semibold ${color}`}>{signed(value, "%p")}</span>;
}

type Archived = Omit<Selected, "publication">;

function CandidatePerformance({ selected, now, label }: { selected: Selected | Archived; now: Date; label: string }) {
  const hasCandidates = sides.some(({ key }) => selected.bySide[key].length > 0);
  const publishedAt = "publication" in selected ? selected.publication.publishedAt : null;

  function status(target: string | null) {
    if (!selected.entry || !target) return "일정 미확인";
    if (now.getTime() < krxCloseAt(selected.entry)) return "기준 종가 대기";
    if (now.getTime() < krxCloseAt(target)) return "마감 대기";
    if (krxCloseTime(target) !== "15:30") return "15:30 종가 결측";
    return "비교 자료 부족";
  }

  return <div className="mt-4 border-t border-white/10 pt-3">
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-300">
      {publishedAt && <span>운영 공개 확인 <time dateTime={publishedAt} className="tabular-nums">{seoulTime.format(new Date(publishedAt))} KST</time></span>}
      <span>성과 기준 종가 {selected.entry ? `${selected.entry} 15:30 KST` : "일정 미확인"}</span>
    </div>
    {hasCandidates && <div className="mt-3 overflow-x-auto">
      <table className="w-full min-w-[29rem] text-left text-xs tabular-nums">
        <caption className="pb-2 text-left font-medium">{label} · 시장 대비 중앙값</caption>
        <thead className="text-zinc-400">
          <tr>
            <th scope="col" className="pb-2 pr-3">후보</th>
            {horizons.map(({ key, label }) => <th key={key} scope="col" className="pb-2 pr-3 font-medium">
              {label}<span className="block text-[11px]">{selected.targets[key]}</span>
            </th>)}
          </tr>
        </thead>
        <tbody>
          {sides.map(({ key: side, label }) => <tr key={side} className="border-t border-white/10">
            <th scope="row" className="py-2 pr-3">{label} 후보</th>
            {horizons.map(({ key }) => {
              const rows = selected.bySide[side];
              const values = rows.flatMap(row => row.values[key] ? [row.values[key].excess] : []);
              return <td key={key} className="py-2 pr-3">
                {values.length ? <>
                  <RelativeReturn value={median(values)} />
                  <span className="block text-[11px] text-zinc-400">비교 {values.length}/{rows.length}건</span>
                </> : <span className="text-zinc-400">{rows.length ? status(selected.targets[key]) : "해당 없음"}</span>}
              </td>;
            })}
          </tr>)}
        </tbody>
      </table>
    </div>}
    {hasCandidates ? <details className="mt-2">
      <summary className="cursor-pointer text-sm font-medium text-zinc-200">{label} 종목과 성과</summary>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[38rem] text-left text-xs tabular-nums">
          <caption className="sr-only">{label} 종목의 기간별 시장 대비 등락률</caption>
          <thead className="text-zinc-400">
            <tr>
              <th scope="col" className="pb-2 pr-3">순위</th>
              <th scope="col" className="pb-2 pr-3">종목</th>
              {horizons.map(({ key, label }) => <th key={key} scope="col" className="pb-2 pr-3 font-medium">
                {label}{selected.targets[key] && <span className="block text-[11px]">{selected.targets[key]}</span>}
              </th>)}
            </tr>
          </thead>
          <tbody>
            {sides.flatMap(({ key: side, label }) => selected.bySide[side].map(row =>
              <tr key={`${side}:${row.code}`} className="border-t border-white/10">
                <th scope="row" className="whitespace-nowrap py-2 pr-3">{label} {row.rank}위</th>
                <td className="py-2 pr-3">
                  <StockChartButton code={row.code} name={row.name} />
                  <span className="block text-[11px] text-zinc-400">{row.code} · {row.market ? marketNames[row.market] : "시장 미확인"}</span>
                </td>
                {horizons.map(({ key }) => {
                  const result = row.values[key];
                  return <td key={key} className="whitespace-nowrap py-2 pr-3">
                    {result ? <>
                      <RelativeReturn value={result.excess} />
                      <span className="block text-[11px] text-zinc-400">종목 {signed(result.stock)} · 지수 {signed(result.market)}</span>
                    </> : <span className="text-zinc-400">{row.market ? status(selected.targets[key]) : "시장 미확인"}</span>}
                  </td>;
                })}
              </tr>,
            ))}
          </tbody>
        </table>
      </div>
    </details> : <p className="mt-2 text-xs text-zinc-400">선택 거래일에 후보 종목이 없습니다.</p>}
  </div>;
}

export function VerifiedPerformance({ report, archived, date, reconstructed, now }: {
  report: Report | null; archived: Archived | null; date?: string; reconstructed?: boolean; now: Date;
}) {
  return <section aria-labelledby="published-performance-title" className="mb-4 rounded-xl border border-white/10 bg-[#151a22] p-4">
    <h2 id="published-performance-title" className="font-semibold">{archived ? "추천일 기준 시장 대비 성과" : "실제 공개 후 시장 대비 성과"}</h2>
    <p className="mt-1 text-xs text-zinc-400">{archived ? "추천일 KRX 15:30 종가 기준으로 계산한 예측 성과입니다." : "공개 확인 후 처음 도래하는 KRX 15:30 종가를 기준으로 삼습니다."} 종목 등락률에서 같은 기간 소속 시장 지수 등락률을 뺀 값의 중앙값입니다.</p>
    {archived && <CandidatePerformance selected={archived} now={now} label={date + (reconstructed ? " 복원 순위" : " 보관 순위")} />}
    {!report ? <p role="status" className="mt-3 text-sm text-zinc-400">공개 검증 기록을 불러오지 못했습니다.</p> : <>
      {report.selected ? archived ? <details className="mt-4 border-t border-white/10 pt-3">
        <summary className="cursor-pointer text-sm font-medium">최초 공개 순위의 시장 대비 성과</summary>
        <p className="mt-2 text-xs text-zinc-400">공개 확인 후 처음 도래하는 KRX 15:30 종가 기준입니다.</p>
        <CandidatePerformance selected={report.selected} now={now} label={date + " 최초 공개 순위"} />
      </details> : <CandidatePerformance selected={report.selected} now={now} label={date + " 최초 공개 순위"} /> : date && reconstructed !== undefined &&
        <p className="mt-2 text-xs text-zinc-400">{reconstructed ? "선택 거래일의 복원 순위는 공개 후 성과 집계에서 제외됩니다." :
          "선택 거래일의 최초 공개 순위를 확인할 수 없습니다."}</p>}
      {report.publications > 0 ? <details className="mt-4 border-t border-white/10 pt-3" open={!report.selected && !archived}>
        <summary className="cursor-pointer text-sm font-medium">실제 공개 후 누적 성과 · 공개 순위 {readableNumber.format(report.publications)}건</summary>
        <p className="mt-2 text-xs text-zinc-400">최초 공개 후 첫 KRX 15:30 종가를 기준으로 집계합니다. 복원 순위는 제외합니다.</p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[29rem] text-left text-xs tabular-nums">
            <caption className="sr-only">최초 공개 순위 기준 기간별 시장 대비 등락률 중앙값과 표본 수</caption>
            <thead className="text-zinc-400">
              <tr>
                <th scope="col" className="pb-2 pr-3">후보</th>
                {horizons.map(({ key, label }) => <th key={key} scope="col" className="pb-2 pr-3 font-medium">
                  {label}
                  {report.firstTargets[key] && <span className="block text-[11px]">첫 평가일 {report.firstTargets[key]}</span>}
                </th>)}
              </tr>
            </thead>
            <tbody>
              {sides.map(({ key: side, label }) => <tr key={side} className="border-t border-white/10">
                <th scope="row" className="py-2 pr-3">{label} 후보</th>
                {horizons.map(({ key }) => {
                  const { median, paired, due, total, unscheduled } = report.periods[side][key];
                  const waiting = total - due - unscheduled;
                  return <td key={key} className="py-2 pr-3">
                    {median !== null ? <RelativeReturn value={median} /> : <span className="text-zinc-400">
                      {!total ? "해당 없음" : due ? "비교 자료 부족" : waiting ? "마감 대기" : "일정 미확인"}
                    </span>}
                    {total > 0 && <span className="block text-[11px] text-zinc-400">
                      {due > 0 && `비교 ${readableNumber.format(paired)}/${readableNumber.format(due)}건`}
                      {waiting > 0 && `${due ? " · " : ""}대기 ${readableNumber.format(waiting)}건`}
                      {unscheduled > 0 && `${due || waiting ? " · " : ""}일정 미확인 ${readableNumber.format(unscheduled)}건`}
                    </span>}
                  </td>;
                })}
              </tr>)}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-zinc-400">표본 수는 마감이 지난 후보 중 종목과 시장 종가를 모두 확인한 추천 건수입니다.</p>
      </details> : <p role="status" className="mt-3 text-sm text-zinc-400">운영 공개를 확인한 순위가 아직 없습니다.</p>}

    </>}
  </section>;
}
