import Link from "next/link";
import { DataFreshness } from "@/components/DataFreshness";
import { PageHeader } from "@/components/PageHeader";
import { StockChartButton } from "@/components/StockChartProvider";
import { loadChangeBoard } from "@/lib/stock-changes/board";
import { groupLabels, signed, type Group, type Signal } from "@/lib/stock-changes/rank";
import { rankRecommendations, recommendationLimit, type Recommendation, type RecommendationSide } from "@/lib/stock-changes/recommendations";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const number = new Intl.NumberFormat("ko-KR");
const time = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short" });
const colors = { up: "text-rose-300", down: "text-sky-300", neutral: "text-zinc-300" };
const statusLabels = { used: "반영", context: "참고", missing: "자료 부족" };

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

const sideLabels = { buy: "매수추천", sell: "매도추천" };
const sideColors = { buy: colors.up, sell: colors.down };

function RecommendationList({ side, rows }: { side: RecommendationSide; rows: Recommendation[] }) {
  return <section aria-labelledby={`recommendation-${side}`} className="self-start overflow-hidden rounded-xl border border-white/10 bg-[#151a22]">
    <div className="flex items-baseline justify-between gap-3 border-b border-white/10 px-4 py-3.5 sm:px-5">
      <h2 id={`recommendation-${side}`} className={`text-lg font-semibold ${sideColors[side]}`}>{sideLabels[side]}</h2>
      <span className="text-xs tabular-nums text-zinc-400">{rows.length}종목</span>
    </div>
    <ol className="divide-y divide-white/10">
      {rows.map(({ stock, rank, score, supportCount, reasons, opposing, minerviniPoints }) => <li key={stock.code} value={rank} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 gap-y-2 px-4 py-3.5 sm:px-5">
        <span aria-label={`${sideLabels[side]} ${rank}위`} className="text-sm font-semibold tabular-nums text-zinc-400">{rank}</span>
        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2"><StockChartButton code={stock.code} name={stock.name} /><span className="text-xs text-zinc-400">{stock.code}</span></div>
            <span className={`text-sm font-semibold tabular-nums ${sideColors[side]}`}>{score.toFixed(1)}점</span>
          </div>
          <p className="mt-1 flex flex-wrap gap-x-2 text-xs tabular-nums text-zinc-300">
            <span>{stock.market}{stock.sector ? ` · ${stock.sector}` : ""}</span>
            <span>{stock.close != null ? `${number.format(stock.close)}원` : "종가 결측"}</span>
            {stock.change != null && <span className={colors[stock.change > 0 ? "up" : stock.change < 0 ? "down" : "neutral"]}>{signed(stock.change)}</span>}
            <span className="text-zinc-400">근거 영역 {supportCount}개</span>
          </p>
          {stock.minervini && minerviniPoints != null && <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-xs tabular-nums text-zinc-400">
            <Link href="/minervini" className="font-medium text-zinc-200 hover:underline">미너비니</Link>
            <span>종합 {stock.minervini.score.toFixed(1)}</span>
            <span>RS {stock.minervini.rs.toFixed(1)}</span>
            <span>VCP {stock.minervini.vcp ? "충족" : "미충족"}</span>
            <span className={colors[minerviniPoints > 0 ? "up" : minerviniPoints < 0 ? "down" : "neutral"]}>{minerviniPoints > 0 ? "+" : ""}{minerviniPoints.toFixed(1)}점 반영</span>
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
      </li>)}
      {!rows.length && <li className="px-4 py-8 text-center text-sm text-zinc-400">조건에 맞는 추천 종목이 없습니다.</li>}
    </ol>
  </section>;
}

type Filters = { q?: string; market?: string; group?: string };
export default async function StockChangesPage({ searchParams }: { searchParams: Promise<Filters> }) {
  const [board, filters] = await Promise.all([loadChangeBoard(), searchParams]);
  const q = typeof filters.q === "string" ? filters.q.trim().slice(0, 40) : "";
  const market = filters.market === "KOSPI" || filters.market === "KOSDAQ" ? filters.market : "";
  const group = typeof filters.group === "string" && Object.hasOwn(groupLabels, filters.group) ? filters.group as Group : "";
  const ranked = rankRecommendations(board.rows, board.date);
  const shortlist = (side: RecommendationSide) => ranked[side].filter(({ stock }) => (!market || stock.market === market) &&
    (!group || stock.signals.some(signal => signal.group === group && signal.points > 0)) &&
    (!q || `${stock.name} ${stock.code}`.toLowerCase().includes(q.toLowerCase()))).slice(0, recommendationLimit);
  const buy = shortlist("buy"), sell = shortlist("sell");
  const control = "h-10 rounded-lg border border-white/15 bg-[#0f151d] px-3 text-sm text-zinc-100";

  return <div>
    <PageHeader title="종목 변화 레이더" description="가격·수급·기업 신호를 종합해 매수·매도 방향별로 중요한 종목을 최대 10개씩 보여줍니다." />
    <DataFreshness basis={board.date} updatedAt={board.generatedAt} basisDetail={`KRX 정규장 15:30 KST · 비교일 ${board.previous ?? "미확인"}`}
      updateDetail="순위 계산 시각 · 원본 갱신 시각은 각 근거에 표시" />
    {(!board.verified || board.error) && <p role="status" className="mb-4 rounded-lg border border-amber-400/25 bg-amber-400/5 p-3 text-sm text-amber-200">
      {board.error ?? "기준 거래일 KRX 15:30 종가 확인을 기다리는 중입니다."}
    </p>}
    {board.context.length > 0 && <section aria-label="시장 배경" className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
      {board.context.map(item => <Link href={item.href} key={item.label} className="rounded-lg border border-white/10 bg-[#151a22] px-3 py-2.5 hover:border-white/25">
        <span className="block text-xs text-zinc-400">{item.label}</span>
        <strong className="mt-0.5 block text-sm tabular-nums text-zinc-100">{item.value}</strong>
        <span className="mt-0.5 block text-[11px] text-zinc-400">{item.date} · {item.basis}</span>
      </Link>)}
    </section>}
    <form action="/stock-changes" className="mb-4 flex flex-wrap items-end gap-2">
      <label className="grid min-w-36 flex-1 gap-1 text-xs text-zinc-400">종목명·코드
        <input name="q" defaultValue={q} maxLength={40} type="search" className={control} placeholder="종목 검색" />
      </label>
      <label className="grid gap-1 text-xs text-zinc-400">시장
        <select name="market" defaultValue={market} className={control}>
          <option value="">전체</option><option value="KOSPI">코스피</option><option value="KOSDAQ">코스닥</option>
        </select>
      </label>
      <label className="grid gap-1 text-xs text-zinc-400">변화 유형
        <select name="group" defaultValue={group} className={control}>
          <option value="">전체</option>{Object.entries(groupLabels).filter(([key]) => key !== "risk").map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
      </label>
      <button className="h-10 rounded-lg bg-emerald-400 px-4 text-sm font-semibold text-[#092019] hover:bg-emerald-300">적용</button>
    </form>
    <p className="mb-2 text-right text-xs text-zinc-400">기준일 종가 확인 {number.format(board.verified)} / {number.format(board.universe)}종목</p>
    <nav aria-label="추천 목록 바로가기" className="mb-3 flex gap-2 lg:hidden">
      <a href="#recommendation-buy" className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-rose-300">매수추천 {buy.length}</a>
      <a href="#recommendation-sell" className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-sky-300">매도추천 {sell.length}</a>
    </nav>
    <div className="grid gap-4 lg:grid-cols-2">
      <RecommendationList side="buy" rows={buy} />
      <RecommendationList side="sell" rows={sell} />
    </div>
    <details className="mt-5 rounded-xl border border-white/10 bg-[#151a22] px-4 py-3">
      <summary className="cursor-pointer text-sm font-medium text-zinc-200">점수 산정과 데이터 상태</summary>
      <p className="my-3 text-xs leading-relaxed text-zinc-400">확인된 KRX 종가를 바탕으로 두 개 이상 영역의 신호가 같은 방향을 지지할 때 추천에 포함합니다. 상반된 신호는 점수에서 차감하고 거래량·거래대금은 방향을 뒷받침할 때 가산합니다. 수급·공매도·대차는 종가 기준일과 같은 날의 자료를 추천 점수에 반영합니다.</p>
      <p className="my-3 text-xs leading-relaxed text-zinc-400">미너비니는 같은 기준일의 종가가 일치할 때 반영합니다. 종합점수와 RS를 하나의 점수로 합쳐 최대 8점까지 보정하며, VCP 충족은 매수추천에 4점을 더하고 매도추천에서 4점을 뺍니다.</p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {board.sources.map(source => <li key={source.name} className="rounded-md border border-white/10 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-baseline gap-x-2"><Link className="font-medium text-zinc-100 hover:underline" href={source.href}>{source.name}</Link>
            <span className={source.state === "missing" ? "text-amber-300" : "text-zinc-300"}>{statusLabels[source.state]}</span>
            {source.date && <time dateTime={source.date} className="text-zinc-400">{source.date}</time>}
          </div>
          <p className="mt-1 text-zinc-400">{source.detail}</p>
          {source.observedAt && <time dateTime={source.observedAt} className="mt-0.5 block text-zinc-500">갱신·수집 {time.format(new Date(source.observedAt))} KST</time>}
        </li>)}
      </ul>
    </details>
  </div>;
}
