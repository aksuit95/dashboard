import { ContrarianPanel } from "./ContrarianPanel";
import Link from "next/link";
import { DataFreshness } from "@/components/DataFreshness";
import { PageHeader } from "@/components/PageHeader";
import { RecommendationList } from "./Lists";
import { MarketContextCards } from "./MarketContextCards";
import { SectorLeaders } from "./SectorLeaders";
import { loadChangeBoard } from "@/lib/stock-changes/board";
import { groupLabels, type Group } from "@/lib/stock-changes/rank";
import { shortlistRecommendations, type RecommendationSide, type RecommendationPeriod } from "@/lib/stock-changes/recommendations";
import { loadScoreChanges } from "@/lib/stock-changes/publication";
import { buyStretchStartDate } from "@/lib/stock-changes/buy-stretch";
import { loadFiveSessionMarketContext } from "@/lib/stock-changes/five-session-market-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const number = new Intl.NumberFormat("ko-KR");
const time = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short" });
const statusLabels = { used: "반영", context: "참고", missing: "자료 부족" };

type Filters = { q?: string; market?: string; group?: string; trend?: string; period?: string };
export default async function StockChangesPage({ searchParams }: { searchParams: Promise<Filters> }) {
  const [board, filters] = await Promise.all([loadChangeBoard(), searchParams]);
  const q = typeof filters.q === "string" ? filters.q.trim().slice(0, 40) : "";
  const market = filters.market === "KOSPI" || filters.market === "KOSDAQ" ? filters.market : "";
  const group = typeof filters.group === "string" && Object.hasOwn(groupLabels, filters.group) ? filters.group as Group : "";
  const onlyConfirmed = filters.trend === "confirmed";
  const period = filters.period === "5" ? "5" : "1";
  const weekly = period === "5";
  const comparison = await loadScoreChanges(board, period);
  const context = weekly ? await loadFiveSessionMarketContext(comparison.date ?? board.date, new Date(board.generatedAt)) : board.context;
  const referenceDate = weekly ? comparison.fiveSessionDate : comparison.previous;
  const periodHref = (target: RecommendationPeriod) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (market) params.set("market", market);
    if (group) params.set("group", group);
    if (onlyConfirmed) params.set("trend", "confirmed");
    if (target === "5") params.set("period", target);
    const query = params.toString();
    return query ? `/stock-changes?${query}` : "/stock-changes";
  };
  const shortlist = (side: RecommendationSide) => shortlistRecommendations(comparison.recommendations[side].filter(({ stock }) =>
    (!market || stock.market === market) && (!group || stock.signals.some(signal => signal.group === group && signal.points > 0)) &&
    (!q || (stock.name + " " + stock.code).toLowerCase().includes(q.toLowerCase()))), onlyConfirmed);
  const control = "h-10 rounded-lg border border-white/15 bg-[#0f151d] px-3 text-sm text-zinc-100";

  return <div>
    <PageHeader title="종목 변화 레이더" description={weekly
      ? "5거래일 전 대비 방향 점수가 크게 개선되거나 악화된 종목을 매수·매도 각각 최대 10개씩 보여줍니다."
      : "직전 거래일 대비 방향 점수가 크게 개선되거나 악화된 종목을 매수·매도 각각 최대 10개씩 보여줍니다."} />
    <DataFreshness basis={board.date} updatedAt={board.generatedAt} basisDetail={`KRX 정규장 15:30 KST · 비교일 ${(weekly ? referenceDate : board.previous) ?? "미확인"}`}
      updateDetail="순위 계산 시각 · 원본 갱신 시각은 각 근거에 표시" />
    <nav aria-label="순위 비교 기간" className="mb-4 flex flex-wrap gap-2">
      {([["1", "하루"], ["5", "5거래일"]] as const).map(([value, label]) =>
        <Link key={value} href={periodHref(value)} aria-current={period === value ? "page" : undefined}
          className={`rounded-md border px-4 py-2 text-sm font-medium ${period === value
            ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-200" : "border-white/15 text-zinc-300 hover:border-white/30"}`}>
          {label}
        </Link>)}
      <Link href={weekly ? "/stock-changes/history?period=5" : "/stock-changes/history"}
        className="rounded-md border border-white/15 px-4 py-2 text-sm font-medium text-zinc-300 hover:border-white/30">날짜별 순위</Link>
    </nav>
    {(!board.verified || board.error) && <p role="status" className="mb-4 rounded-lg border border-amber-400/25 bg-amber-400/5 p-3 text-sm text-amber-200">
      {board.error ?? "기준 거래일 KRX 15:30 종가 확인을 기다리는 중입니다."}
    </p>}
    <MarketContextCards cards={context} weekly={weekly} />
    <SectorLeaders data={comparison.sectorLeadership} period={period} />
    <form action="/stock-changes" className="mb-4 flex flex-wrap items-end gap-2">
      {weekly && <input type="hidden" name="period" value={period} />}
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
      <label className="grid gap-1 text-xs text-zinc-400">미너비니 추세
        <select name="trend" defaultValue={onlyConfirmed ? "confirmed" : ""} className={control}>
          <option value="">전체</option><option value="confirmed">추세 확인 종목만</option>
        </select>
      </label>
      <button className="h-10 rounded-lg bg-emerald-400 px-4 text-sm font-semibold text-[#092019] hover:bg-emerald-300">적용</button>
    </form>
    {comparison.coverage && <p className="mb-2 text-right text-xs text-zinc-400">
      {weekly ? "5거래일 종가 비교" : "두 거래일 종가 비교"} {number.format(comparison.coverage.prices)}종목
    </p>}
    <nav aria-label="레이더 바로가기" className="mb-3 flex flex-wrap gap-2 lg:hidden">
      <a href="#recommendation-buy" className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-rose-300">매수</a>
      <a href="#recommendation-sell" className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-sky-300">매도</a>
      <a href="#contrarian" className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-amber-200">역발상 매수</a>
      {weekly && <a href="#contrarian-sell" className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-violet-200">역발상 매도</a>}
    </nav>
    <p role="status" className="mb-3 text-sm text-zinc-300">
      {comparison.date && referenceDate ? <>점수 기준 {referenceDate} → {comparison.date} · KRX 15:30 KST
        {comparison.date >= buyStretchStartDate && <span className="ml-2 text-zinc-400">매수 급등 감점 적용</span>}
        {(comparison.reconstructed || (weekly && comparison.fiveSessionReconstructed)) &&
          <span className="ml-2 text-zinc-400">당시 저장 자료로 재계산</span>}
        {comparison.date !== board.date && <span className="ml-2 text-amber-200">최신 거래일 자료 수집 중</span>}</> :
        "두 거래일의 비교 가능한 KRX 점수 자료가 들어오면 순위를 표시합니다."}
    </p>
    {!weekly && comparison.fiveSessionDate && <p className="mb-3 text-xs text-zinc-400">
      5거래일 전 비교일 {comparison.fiveSessionDate} · KRX 15:30 KST · 참고용 점수 변화
      {comparison.fiveSessionReconstructed && " · 당시 저장 자료로 복원"}
    </p>}
    {comparison.date && <ContrarianPanel weekly={weekly} date={comparison.date} capturedAt={weekly ? comparison.capturedAt ?? undefined : undefined} />}
    {weekly && !comparison.coverage?.prices
      ? <p className="rounded-xl border border-white/10 bg-[#151a22] px-4 py-5 text-sm text-zinc-300">5거래일 전과 비교할 수 있는 KRX 점수 자료가 아직 없습니다.</p>
      : <div className="grid gap-4 lg:grid-cols-2">
          <RecommendationList side="buy" rows={shortlist("buy")} onlyConfirmed={onlyConfirmed} streakAvailable={comparison.streakAvailable} period={period} showFiveSession={!weekly} />
          <RecommendationList side="sell" rows={shortlist("sell")} onlyConfirmed={onlyConfirmed} streakAvailable={comparison.streakAvailable} period={period} showFiveSession={!weekly} />
        </div>}
    <details className="mt-5 rounded-xl border border-white/10 bg-[#151a22] px-4 py-3">
      <summary className="cursor-pointer text-sm font-medium text-zinc-200">점수 산정과 데이터 상태</summary>
      <p className="my-3 text-xs leading-relaxed text-zinc-400">두 거래일 모두 확인된 자료로 방향 점수를 계산합니다. 기준일에 두 개 이상 영역이 같은 방향을 지지하고 {weekly ? "5거래일 전" : "전일"} 대비 점수가 그 방향으로 움직인 종목을 추천 후보로 봅니다. 매수 순위는 점수 변화량에서 급등 감점을 빼고 정하며, 매도 순위는 점수 하락폭으로 정합니다.</p>
      <p className="my-3 text-xs leading-relaxed text-zinc-400">매수 후보의 KRX 15:30 등락률이 같은 시장·섹터의 비교 종목 중앙값보다 5%p 넘게 높으면, 초과분 1%p당 1.5점을 뺍니다. 비교 종목이 4개 이상일 때 적용하며 최대 12점을 감점합니다.</p>
      {comparison.coverage && <p className="my-3 text-xs leading-relaxed text-zinc-400">
        두 거래일 모두 점수에 쓸 수 있는 종목 · 정규장 거래대금 {number.format(comparison.coverage.activity)} · 공매도 {number.format(comparison.coverage.short)} · 대차잔고 {number.format(comparison.coverage.lending)}
      </p>}
      <p className="my-3 text-xs leading-relaxed text-zinc-400">15:30 거래대금 확대는 해당 방향에 가점을 줍니다. 공매도와 대차잔고는 자료를 따로 확인하고 한 영역의 점수로 합칩니다.</p>
      {!weekly && <p className="my-3 text-xs leading-relaxed text-zinc-400">연속 표시는 저장된 KRX 거래일을 기준으로 시장 전체 상위 10개에 같은 방향으로 2거래일 이상 오른 종목에 붙습니다. 검색과 미너비니 추세 필터를 적용해도 집계 기준은 시장 전체 목록입니다.</p>}
      <p className="my-3 text-xs leading-relaxed text-zinc-400">미너비니 추세 확인은 KRX 15:30 종가로 계산합니다. 매수는 주가 상승, 종가가 50일선 위, 50·150·200일선 정배열, 상승 중인 200일선, 시장 내 RS 70 이상과 RS·모멘텀 동반 개선을 확인합니다. 매도는 주가 하락, 50일선 하회, 시장 내 RS와 모멘텀 동반 하락을 확인합니다.</p>
      <p className="my-3 text-xs leading-relaxed text-zinc-400">시장 내 RS는 두 날 모두 비교 가능한 같은 시장 종목으로 계산합니다. 미너비니 화면의 종합점수·RS·VCP는 참고 항목으로 표시합니다.</p>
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
