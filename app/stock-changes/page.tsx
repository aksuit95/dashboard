import Link from "next/link";
import { DataFreshness } from "@/components/DataFreshness";
import { PageHeader } from "@/components/PageHeader";
import { BuyWatch, HoldingsRisk } from "./Lists";
import { loadChangeBoard } from "@/lib/stock-changes/board";
import { groupLabels, type Group } from "@/lib/stock-changes/rank";
import { rankRecommendations } from "@/lib/stock-changes/recommendations";
import { loadWatchlistView, type Watchlist } from "@/lib/stock-changes/publication";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const number = new Intl.NumberFormat("ko-KR");
const time = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short" });
const statusLabels = { used: "반영", context: "참고", missing: "자료 부족" };

type Filters = { q?: string; market?: string; group?: string };
export default async function StockChangesPage({ searchParams }: { searchParams: Promise<Filters> }) {
  const [board, filters] = await Promise.all([loadChangeBoard(), searchParams]);
  const q = typeof filters.q === "string" ? filters.q.trim().slice(0, 40) : "";
  const market = filters.market === "KOSPI" || filters.market === "KOSDAQ" ? filters.market : "";
  const group = typeof filters.group === "string" && Object.hasOwn(groupLabels, filters.group) ? filters.group as Group : "";
  const ranked = rankRecommendations(board.rows, board.date);
  const { pending, reviewed, published } = await loadWatchlistView(board, ranked);
  const filterWatch = (watch: Watchlist | null) => watch && ({ ...watch, rows: watch.rows.filter(({ stock }) => (!market || stock.market === market) &&
    (!group || stock.signals.some(signal => signal.group === group && signal.points > 0)) &&
    (!q || `${stock.name} ${stock.code}`.toLowerCase().includes(q.toLowerCase()))) });
  const comparable = [...board.closes].flatMap(([code, quote]) => quote.change == null ? [] : [code]);
  const control = "h-10 rounded-lg border border-white/15 bg-[#0f151d] px-3 text-sm text-zinc-100";

  return <div>
    <PageHeader title="종목 변화 레이더" description="장전 관심종목과 다음 거래일 종가 확인 결과, 보유 종목의 위험 신호를 확인합니다." />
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
      <label className="grid min-w-36 flex-1 gap-1 text-xs text-zinc-400">관심종목 검색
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
    <nav aria-label="레이더 바로가기" className="mb-3 flex gap-2 lg:hidden">
      <a href="#recommendation-buy" className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-rose-300">장전 관심종목</a>
      <a href="#recommendation-sell" className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-sky-300">보유 종목 위험 점검</a>
    </nav>
    <div className="grid gap-4 lg:grid-cols-2">
      <BuyWatch pending={filterWatch(pending)} reviewed={filterWatch(reviewed)} published={published} />
      <HoldingsRisk candidates={ranked.sell} comparable={comparable} />
    </div>
    <details className="mt-5 rounded-xl border border-white/10 bg-[#151a22] px-4 py-3">
      <summary className="cursor-pointer text-sm font-medium text-zinc-200">점수 산정과 데이터 상태</summary>
      <p className="my-3 text-xs leading-relaxed text-zinc-400">두 개 이상 영역이 같은 방향을 지지할 때 관심 또는 위험 후보가 됩니다. 상반된 신호를 차감하고 거래대금은 방향이 일치할 때 가산합니다.</p>
      <p className="my-3 text-xs leading-relaxed text-zinc-400">장전 목록은 종가 기준일 다음 거래일에 주가가 오르고 소속 시장 지수(KOSPI·KOSDAQ)를 앞서면 확인을 충족합니다. 미너비니 종합점수·RS·VCP는 같은 날 종가가 일치할 때 참고로 표시합니다.</p>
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
