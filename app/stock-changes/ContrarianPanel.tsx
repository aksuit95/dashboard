import Link from "next/link";
import { readFiveContrarian } from "@/lib/stock-changes/five-contrarian";
import { readContrarian, type ContrarianDay } from "@/lib/stock-changes/contrarian-history";
import { signed } from "@/lib/stock-changes/rank";
import { sectorPerformanceColumns as periods, summarizePerformance, type CandidatePerformance } from "@/lib/stock-changes/recommendation-performance";

type Props = { weekly?: boolean; date: string; capturedAt?: string; performance?: CandidatePerformance | null };

export async function ContrarianPanel(props: Props) {
  const { weekly, date, capturedAt } = props;
  if (!weekly) return <SignalTable {...props} day={await readContrarian(date, capturedAt)} />;
  const record = (await readFiveContrarian())[date];
  const valid = !capturedAt || record?.buy.capturedAt === capturedAt;
  return <>
    <SignalTable {...props} day={valid ? record?.buy : null} />
    <SignalTable {...props} sell day={valid ? record?.sell : null} />
  </>;
}

function SignalTable({ weekly, date, performance, day, sell }: Props & { day?: ContrarianDay | null; sell?: boolean }) {
  const id = sell ? "contrarian-sell" : "contrarian";
  const title = sell ? "역발상 매도" : "역발상 매수";
  const filter = sell
    ? "5거래일 매수 상위 10개 중 누적 8% 이상 상승 · 기관 순매수, 외국인 순매도 또는 중립"
    : weekly
      ? "5거래일 매도 상위 10개 중 누적 8% 이상 하락 · 기관 순매도, 외국인 순매수 또는 중립"
      : "하루 매도 상위 10개 중 당일 4% 이상 하락 · 기관 순매도, 외국인 순매수 또는 중립";
  const history = performance !== undefined;
  const codes = day?.rows.map(row => row.code) ?? [];
  return <section id={id} className="mb-4 scroll-mt-16 rounded-xl border border-amber-300/25 bg-[#151a22] p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className={sell ? "font-semibold text-violet-200" : "font-semibold text-amber-100"}>{title} {day && <span className="ml-1 text-sm">{codes.length}종목</span>}</h2>
      {!history && <Link href={`/stock-changes/history?${weekly ? "period=5&" : ""}date=${date}#${id}`} className="text-xs text-amber-200 underline underline-offset-4">날짜별 1·5·20거래일 성과 →</Link>}
    </div>
    <p className="mt-2 text-xs leading-5 text-zinc-400">{date} KRX 15:30 KST · {filter} · 수급은 최근 5거래일 합계 · RS는 참고용{day?.reconstructed && " · 과거 자료로 복원"}</p>
    {!day ? <p className="mt-3 text-sm">이 날짜의 {title} 기록이 없습니다.</p> : <>
      {day.missing > 0 && <p className="mt-2 text-xs text-amber-200">종가 또는 수급 미확인 {day.missing}종목 제외</p>}
      {!codes.length ? <p className="mt-3 text-sm text-zinc-300">확인된 조건 충족 종목이 없습니다.</p> :
        <div className="mt-3 overflow-x-auto">
          <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
            <thead className="text-zinc-400"><tr>
              {["종목", weekly ? "5거래일 등락률" : "등락률", "기관 5일(주)", "외국인 5일(주)", "미너비니 RS"].map(label =>
                <th key={label} className="px-2 pb-2 font-normal first:text-left">{label}</th>)}
              {history && periods.map(p => <th key={p.key} className="px-2 pb-2 font-normal">{p.label}
                <span className="block">{performance?.targets[p.key]}</span></th>)}
            </tr></thead>
            <tbody>{day.rows.map(row => <tr key={row.code} className="border-t border-white/10">
              <td className="px-2 py-3 text-left"><strong>{row.name}</strong> <span className="text-zinc-400">{row.code} · {sell ? "매수" : "매도"} {row.rank}위</span></td>
              <td className={sell ? "px-2 text-rose-300" : "px-2 text-sky-300"}>{signed(row.change)}</td>
              <td className="px-2">{row.institution.toLocaleString("ko-KR")}</td>
              <td className="px-2">{row.foreign.toLocaleString("ko-KR")}</td>
              <td className="px-2">{row.rs !== null && row.rs >= 70 && <span className="mr-2 rounded bg-amber-300/15 px-2 py-1 text-amber-200">RS 70 이상</span>}{row.rs?.toFixed(1) ?? "—"}</td>
              {history && periods.map(({ key }) => {
                const value = performance?.byCode.get(row.code)?.[key];
                const target = performance?.targets[key];
                return <td key={key} className={`px-2 ${value == null ? "text-zinc-400" : value > 0 ? "text-rose-300" : "text-sky-300"}`}>
                  {value != null ? signed(value) : !target || !performance ? "일정 미확인" : target > performance.asOf ? "마감 대기" : "종가 결측"}
                </td>;
              })}
            </tr>)}</tbody>
            {performance && <tfoot><tr className="border-t border-white/20 font-semibold">
              <td colSpan={5} className="px-2 pt-3 text-left">평균 수익률 · 확인 건수</td>
              {periods.map(({ key }) => {
                const { mean, count } = summarizePerformance(codes, key, performance.byCode);
                return <td key={key} className="px-2 pt-3">{mean === null ? "—" : signed(mean)} · {count}/{codes.length}</td>;
              })}
            </tr></tfoot>}
          </table>
        </div>}
      {history && codes.length > 0 && <p className="mt-3 text-xs text-zinc-400">추천일 {performance?.basis ?? "미확인"} KRX 15:30 KST 종가 기준 · {performance ? `최근 완료일 ${performance.asOf}` : "종가 일정 확인 불가"}</p>}
    </>}
  </section>;
}
