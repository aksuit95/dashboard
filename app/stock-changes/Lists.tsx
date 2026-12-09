import Link from "next/link";
import { StockChartButton } from "@/components/StockChartProvider";
import { signed, type Signal } from "@/lib/stock-changes/rank";
import { performanceColumns, performanceStatus, type RecommendationPerformance } from "@/lib/stock-changes/recommendation-performance";
import type { RecommendationView, RecommendationSide, RecommendationPeriod } from "@/lib/stock-changes/recommendations";

const number = new Intl.NumberFormat("ko-KR");
const time = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short" });
const colors = { up: "text-rose-300", down: "text-sky-300", neutral: "text-zinc-300" };
const empty = "px-4 py-6 text-sm text-zinc-400";
const panel = "self-start overflow-hidden rounded-xl border border-white/10 bg-[#151a22]";

function Evidence({ signal }: { signal: Signal }) {
  return <li className="border-l border-white/10 pl-3">
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <Link href={signal.href} className={`text-sm font-medium hover:underline ${colors[signal.direction]}`}>{signal.label}</Link>
      <time dateTime={signal.date} className="text-xs tabular-nums text-zinc-400">{signal.date}</time>
    </div>
    <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{signal.detail}</p>
    {signal.observedAt && <time dateTime={signal.observedAt} className="text-[11px] text-zinc-500">원본 갱신·수집 {time.format(new Date(signal.observedAt))} KST</time>}
  </li>;
}

type FollowUp = { basis: string; data: RecommendationPerformance };

function Rows({ rows, followUp, showFiveSession, period }: {
  rows: RecommendationView[]; followUp?: FollowUp; showFiveSession: boolean; period: RecommendationPeriod;
}) {
  return <ol className="divide-y divide-white/10">
    {rows.map(({ side, stock, rank, score, previousScore, scoreChange, fiveSessionChange, supportCount, reasons, opposing, buyStretch, trend, streak }) => {
      return <li key={stock.code} value={rank} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 px-4 py-3.5 sm:px-5">
        <span aria-label={`${rank}위`} className="text-sm font-semibold tabular-nums text-zinc-400">{rank}</span>
        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <StockChartButton code={stock.code} name={stock.name} /><span className="text-xs text-zinc-400">{stock.code}</span>
              {streak && <span className={`text-xs font-medium tabular-nums ${side === "buy" ? colors.up : colors.down}`}
                title={`${streak.since}부터 확인된 시장 전체 상위 10개 기록`}>{side === "buy" ? "매수" : "매도"} {streak.days}거래일 연속</span>}
            </div>
            <span className={`text-sm font-semibold tabular-nums ${side === "buy" ? colors.up : colors.down}`}>{signed(scoreChange, "점")}</span>
          </div>
          <p className="mt-1 flex flex-wrap gap-x-2 text-xs tabular-nums text-zinc-300">
            <span>{stock.market}{stock.sector ? ` · ${stock.sector}` : ""}</span>
            <span>{stock.close != null ? `${number.format(stock.close)}원` : "종가 결측"}</span>
            {stock.change != null && <span className={colors[stock.change > 0 ? "up" : stock.change < 0 ? "down" : "neutral"]}>{signed(stock.change)}</span>}
            <span className="text-zinc-400">근거 영역 {supportCount}개</span>
            <span>{period === "5" ? "5거래일 전 점수" : "전일 점수"} {signed(previousScore, "")} → {signed(score, "")}</span>
            {showFiveSession && <span className={fiveSessionChange == null ? "text-zinc-400" :
              colors[fiveSessionChange > 0 ? "up" : fiveSessionChange < 0 ? "down" : "neutral"]}>
              5거래일 대비 {fiveSessionChange == null ? "자료 없음" : signed(fiveSessionChange, "점")}
            </span>}
          </p>
          {buyStretch && <p className="mt-1 text-xs tabular-nums text-zinc-400">
            섹터 대비 {signed(buyStretch.sectorExcess, "%p")} · 급등 감점 {signed(-buyStretch.penalty, "점")} · 순위 점수 {signed(buyStretch.rankingScore, "점")}
          </p>}
          {followUp && <dl className="mt-2 grid grid-cols-2 gap-1 rounded-md bg-white/5 p-2 text-xs tabular-nums sm:grid-cols-4">
            {performanceColumns.map(({ key, label }) => {
              const value = followUp.data.byCode.get(stock.code)?.[key];
              return <div key={key}>
                <dt className="text-zinc-400">{label}</dt>
                <dd className={colors[value == null || value === 0 ? "neutral" : value > 0 ? "up" : "down"]}>
                  {value == null ? performanceStatus(key, followUp.basis, followUp.data) : signed(value)}
                </dd>
              </div>;
            })}
          </dl>}
          {trend && <p className="mt-2 flex flex-wrap gap-x-2 text-xs tabular-nums text-zinc-400">
            {trend.state === "confirmed" && <strong className={side === "buy" ? colors.up : colors.down}>미너비니 추세 확인</strong>}
            <span>시장 내 RS {trend.previousRs.toFixed(1)} → {trend.rs.toFixed(1)}</span>
            <span>50일선 {trend.above50 ? "위" : trend.below50 ? "아래" : "수준"}</span>
          </p>}
          {stock.minervini && <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-xs tabular-nums text-zinc-400">
            <Link href="/minervini" className="font-medium text-zinc-200 hover:underline">미너비니 참고</Link>
            <span>종합 {stock.minervini.score.toFixed(1)}</span>
            <span>RS {stock.minervini.rs.toFixed(1)}</span>
            <span>VCP {stock.minervini.vcp ? "충족" : "미충족"}</span>
          </p>}
          <ul className="mt-2 space-y-2">{reasons.slice(0, 2).map(signal => <Evidence key={signal.group} signal={signal} />)}</ul>
          {(reasons.length > 2 || opposing) && <details className="mt-2 text-xs text-zinc-400">
            <summary className="cursor-pointer hover:text-zinc-200">추가 근거</summary>
            <ul className="mt-2 space-y-2">
              {reasons.slice(2).map(signal => <Evidence key={signal.group} signal={signal} />)}
              {opposing && <li><p className="mb-1 text-xs text-zinc-400">반대 방향 신호</p><ul><Evidence signal={opposing}/></ul></li>}
            </ul>
          </details>}
        </div>
      </li>;
    })}
  </ol>;
}

export function RecommendationList({ side, rows, onlyConfirmed, streakAvailable, followUp, showFiveSession = false, period = "1" }: {
  side: RecommendationSide; rows: RecommendationView[]; onlyConfirmed: boolean; streakAvailable: boolean;
  followUp?: FollowUp; showFiveSession?: boolean; period?: RecommendationPeriod;
}) {
  const label = side === "buy" ? "매수" : "매도";
  const recurring = rows.filter(row => row.streak).length;
  return <section aria-labelledby={`recommendation-${side}`} className={panel}>
    <div className="flex items-baseline justify-between gap-3 border-b border-white/10 px-4 py-3.5 sm:px-5">
      <h2 id={`recommendation-${side}`} className={`text-lg font-semibold ${side === "buy" ? colors.up : colors.down}`}>{label}</h2>
      <span className="text-xs tabular-nums text-zinc-400">{rows.length}종목
        {period === "1" && (streakAvailable ? ` · 연속 ${recurring}종목` : " · 연속 기록 대기")}
      </span>
    </div>
    <Rows rows={rows} followUp={followUp} showFiveSession={showFiveSession} period={period} />
    {!rows.length && <p className={empty}>{onlyConfirmed ? "미너비니 추세 확인을 충족한 종목이 없습니다." : "점수 변화 기준을 충족한 종목이 없습니다."}</p>}
  </section>;
}
