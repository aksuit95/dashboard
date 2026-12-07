import Link from "next/link";
import { DataFreshness } from "@/components/DataFreshness";
import { PageHeader } from "@/components/PageHeader";
import { StockChartButton } from "@/components/StockChartProvider";
import { loadChangeBoard } from "@/lib/stock-changes/board";
import { groupLabels, signed, type Group, type Signal } from "@/lib/stock-changes/rank";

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

type Filters = { q?: string; market?: string; group?: string; page?: string };
export default async function StockChangesPage({ searchParams }: { searchParams: Promise<Filters> }) {
  const [board, filters] = await Promise.all([loadChangeBoard(), searchParams]);
  const q = typeof filters.q === "string" ? filters.q.trim().slice(0, 40) : "";
  const market = filters.market === "KOSPI" || filters.market === "KOSDAQ" ? filters.market : "";
  const group = typeof filters.group === "string" && Object.hasOwn(groupLabels, filters.group) ? filters.group as Group : "";
  const matching = board.rows.filter(row => (!market || row.market === market) &&
    (!group || row.signals.some(signal => signal.group === group && signal.points > 0)) &&
    (!q || `${row.name} ${row.code}`.toLowerCase().includes(q.toLowerCase())));
  const pageSize = 20, pageCount = Math.max(1, Math.ceil(matching.length / pageSize));
  const requestedPage = Number(filters.page);
  const page = Number.isSafeInteger(requestedPage) ? Math.min(pageCount, Math.max(1, requestedPage)) : 1;
  const visible = matching.slice((page - 1) * pageSize, page * pageSize);
  const pageLink = (value: number) => `/stock-changes?${new URLSearchParams({ q, market, group, page: String(value) })}`;
  const control = "h-10 rounded-lg border border-white/15 bg-[#0f151d] px-3 text-sm text-zinc-100";

  return <div>
    <PageHeader title="종목 변화 레이더" description="종목별로 평소와 달라진 가격·거래활동·수급과 새 공시를 모아 변화가 큰 순서로 봅니다." />
    <DataFreshness basis={board.date} updatedAt={board.generatedAt} basisDetail={`KRX 정규장 15:30 KST · 비교일 ${board.previous ?? "미확인"}`}
      updateDetail="순위 계산 시각 · 원본 갱신 시각은 각 근거에 표시" />
    {(!board.verified || board.error) && <p role="status" className="mb-4 rounded-lg border border-amber-400/25 bg-amber-400/5 p-3 text-sm text-amber-200">
      {board.error ?? "기준 거래일 KRX 15:30 종가가 결측입니다. 확인된 비가격 신호만 표시합니다."}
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
    <div className="mb-2 flex flex-wrap justify-between gap-x-3 text-xs text-zinc-400">
      <span>변화 감지 {number.format(board.rows.length)}종목{matching.length !== board.rows.length ? ` · 필터 결과 ${number.format(matching.length)}종목` : ""}</span>
      <span>당일 종가 확인 {number.format(board.verified)} / {number.format(board.universe)}종목</span>
    </div>
    <ol className="divide-y divide-white/10 overflow-hidden rounded-xl border border-white/10 bg-[#151a22]">
      {visible.map(row => <li key={row.code} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-3 px-4 py-4 sm:grid-cols-[2rem_minmax(8rem,0.85fr)_minmax(0,1.55fr)] sm:px-5">
        <span aria-label={`전체 ${row.rank}위`} className="text-sm font-semibold tabular-nums text-zinc-400">{row.rank}</span>
        <div>
          <div className="flex flex-wrap items-baseline gap-x-2"><StockChartButton code={row.code} name={row.name} /><span className="text-xs text-zinc-400">{row.code}</span></div>
          <div className="mt-1 text-xs text-zinc-400">{row.market}{row.sector ? ` · ${row.sector}` : ""}</div>
          <p className="mt-2 text-sm tabular-nums text-zinc-200">
            {row.close != null ? `${number.format(row.close)}원` : "종가 결측"}
            {row.change != null && <span className={`ml-2 ${colors[row.change >= 0 ? "up" : "down"]}`}>{signed(row.change)}</span>}
          </p>
          <p className="mt-1 text-sm tabular-nums"><strong className="text-emerald-300">{row.score.toFixed(1)}점</strong><span className="ml-2 text-xs text-zinc-400">변화 영역 {row.groupCount}개</span></p>
        </div>
        <ul className="col-start-2 space-y-2.5 sm:col-start-3">{row.signals.map((signal, i) => <Evidence key={`${signal.group}:${i}`} signal={signal} />)}</ul>
      </li>)}
      {!visible.length && <li className="px-4 py-9 text-center text-sm text-zinc-400">{matching.length === board.rows.length ? "현재 확인된 변화 신호가 없습니다." : "필터에 해당하는 종목이 없습니다."}</li>}
    </ol>
    {pageCount > 1 && <nav aria-label="순위 페이지" className="mt-4 flex items-center justify-center gap-4 text-sm text-zinc-300">
      {page > 1 && <Link href={pageLink(page - 1)} className="rounded-md border border-white/15 px-3 py-1.5 hover:bg-white/5">이전</Link>}
      <span>{page} / {pageCount}</span>
      {page < pageCount && <Link href={pageLink(page + 1)} className="rounded-md border border-white/15 px-3 py-1.5 hover:bg-white/5">다음</Link>}
    </nav>}
    <details className="mt-5 rounded-xl border border-white/10 bg-[#151a22] px-4 py-3">
      <summary className="cursor-pointer text-sm font-medium text-zinc-200">점수 산정과 데이터 상태</summary>
      <p className="my-3 text-xs leading-relaxed text-zinc-400">평소 대비 변화 크기와 함께 움직인 영역 수를 반영합니다. 상승·하락 모두 점수를 받을 수 있으며 같은 영역의 추가 신호는 일부만 가산합니다. 당일 종가가 없으면 가격 신호를 계산하지 않습니다. 지연된 수급·공매도 자료는 최근 3거래일만 사용하고 날짜 차이만큼 점수를 줄입니다.</p>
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
