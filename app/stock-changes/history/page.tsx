import Link from "next/link";
import { DataFreshness } from "@/components/DataFreshness";
import { PageHeader } from "@/components/PageHeader";
import { listRecommendationHistory, readRecommendationHistory } from "@/lib/stock-changes/recommendation-history";
import { RecommendationList } from "../Lists";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const number = new Intl.NumberFormat("ko-KR");

export default async function StockChangeHistoryPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const [query, dates] = await Promise.all([searchParams, listRecommendationHistory().catch(() => null)]);
  const requested = typeof query.date === "string" ? query.date : undefined;
  const date = requested ?? dates?.[0];
  const snapshot = date && dates?.includes(date) ? await readRecommendationHistory(date).catch(() => null) : null;

  return <div>
    <Link href="/stock-changes" className="mb-3 inline-block text-sm text-zinc-300 hover:underline">종목 변화 레이더</Link>
    <PageHeader title="날짜별 매수·매도 순위" description="각 거래일에 저장된 시장 전체 매수·매도 상위 10개를 확인할 수 있습니다." />
    {dates && dates.length > 0 && <form action="/stock-changes/history" className="mb-4 flex flex-wrap items-end gap-2">
      <label className="grid min-w-40 gap-1 text-xs text-zinc-400">거래일
        <select name="date" defaultValue={date && dates.includes(date) ? date : dates[0]} className="h-10 rounded-lg border border-white/15 bg-[#0f151d] px-3 text-sm text-zinc-100">
          {dates.map(session => <option key={session} value={session}>{session}</option>)}
        </select>
      </label>
      <button className="h-10 rounded-lg bg-emerald-400 px-4 text-sm font-semibold text-[#092019] hover:bg-emerald-300">조회</button>
    </form>}
    {snapshot ? <>
      <DataFreshness basis={snapshot.date} updatedAt={snapshot.savedAt} basisDetail={`KRX 정규장 15:30 KST 종가 · 비교일 ${snapshot.previous}`}
        updateDetail={snapshot.reconstructed ? "검증된 저장 자료로 복원한 순위" : "순위 저장 시각"} />
      <p className="mb-3 text-sm text-zinc-400">두 거래일 종가 비교 {number.format(snapshot.compared)}종목</p>
      <div className="grid gap-4 lg:grid-cols-2">
        <RecommendationList side="buy" rows={snapshot.recommendations.buy} onlyConfirmed={false} streakAvailable={snapshot.streakAvailable} />
        <RecommendationList side="sell" rows={snapshot.recommendations.sell} onlyConfirmed={false} streakAvailable={snapshot.streakAvailable} />
      </div>
    </> : <p role="status" className="rounded-lg border border-white/10 px-4 py-3 text-sm text-zinc-300">
      {!dates || (date && dates.includes(date)) ? "저장된 순위를 불러올 수 없습니다." :
        requested ? "선택한 거래일의 순위 기록이 없습니다." : "저장된 순위가 아직 없습니다."}
    </p>}
  </div>;
}
