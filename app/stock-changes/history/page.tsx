import { readContrarian } from "@/lib/stock-changes/contrarian-history";
import { loadContrarianPerformance } from "@/lib/stock-changes/recommendation-performance";
import { ContrarianPanel } from "../ContrarianPanel";
import { RankingPerformanceSummary } from "../RankingPerformanceSummary";
import Link from "next/link";
import { unstable_cache } from "next/cache";
import { DataFreshness } from "@/components/DataFreshness";
import { PageHeader } from "@/components/PageHeader";
import { fetchKrxDailyObservationRange } from "@/lib/sources/krx-daily-prices";
import { signed } from "@/lib/stock-changes/rank";
import { fiveSessionHistoryDirectory, listRecommendationHistory, readRecommendationHistory } from "@/lib/stock-changes/recommendation-history";
import {
  loadRecommendationPerformance, performanceColumns, performanceStatus, summarizePerformance, type RecommendationPerformance,
} from "@/lib/stock-changes/recommendation-performance";
import { archivedMarketPerformance, loadVerificationReport } from "@/lib/stock-changes/verification-report";
import { RecommendationList } from "../Lists";
import { MarketContextCards } from "../MarketContextCards";
import { SectorLeaders } from "../SectorLeaders";
import { SectorPerformance } from "./SectorPerformance";
import { VerifiedPerformance } from "./VerifiedPerformance";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const number = new Intl.NumberFormat("ko-KR");
const cachedKrxRange = unstable_cache(async (code: string, from: string, through: string) => {
  const deadline = AbortSignal.timeout(8500);
  return fetchKrxDailyObservationRange(code, from, through, (resource, options) => fetch(resource, {
    ...options,
    signal: options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
  }));
}, ["stock-change-history-krx-range"], { revalidate: 300 });

function PerformanceSummary({ basis, data, buy, sell }: {
  basis: string; data: RecommendationPerformance; buy: string[]; sell: string[];
}) {
  return <section aria-labelledby="performance-title" className="mb-4 rounded-xl border border-white/10 bg-[#151a22] p-4">
    <h2 id="performance-title" className="font-semibold">보관 순위의 추천일 기준 주가 변화</h2>
    <p className="mt-1 text-xs text-zinc-400">추천일 KRX 정규장 15:30 종가 대비 등락률 · 최신 완료 거래일 {data.asOf}</p>
    <div className="mt-3 overflow-x-auto">
      <table aria-labelledby="performance-title" className="w-full min-w-[32rem] text-left text-xs tabular-nums">
        <thead className="text-zinc-400">
          <tr>
            <th scope="col" className="pb-2 pr-3">목록</th>
            {performanceColumns.map(({ key, label }) => <th key={key} scope="col" className="pb-2 pr-3 font-medium">
              {label}
              {data.targets[key] && <span className="block text-[11px] font-normal">{data.targets[key]}</span>}
            </th>)}
          </tr>
        </thead>
        <tbody>
          {[{ label: "매수 평균", codes: buy }, { label: "매도 평균", codes: sell }].map(({ label, codes }) =>
            <tr key={label} className="border-t border-white/10">
              <th scope="row" className="py-2 pr-3">{label}</th>
              {performanceColumns.map(({ key }) => {
                const { mean, count, up, down } = summarizePerformance(codes, key, data.byCode);
                return <td key={key} className="py-2 pr-3">
                  {mean == null ? <span className="text-zinc-400">{codes.length ? performanceStatus(key, basis, data) : "해당 종목 없음"}</span> : <>
                    <span className={mean > 0 ? "text-rose-300" : mean < 0 ? "text-sky-300" : "text-zinc-200"}>{signed(mean)}</span>
                    <span className="block text-[11px] text-zinc-400">{count}/{codes.length}종목 · 상승 {up} · 하락 {down}</span>
                  </>}
                </td>;
              })}
            </tr>)}
        </tbody>
      </table>
    </div>
  </section>;
}

export default async function StockChangeHistoryPage({ searchParams }: { searchParams: Promise<{ date?: string; period?: string }> }) {
  const query = await searchParams;
  const period = query.period === "5" ? "5" : "1";
  const weekly = period === "5";
  const directory = weekly ? fiveSessionHistoryDirectory : undefined;
  const rankingDates = await listRecommendationHistory(directory).catch(() => null);
  const extra = weekly ? [] : await listRecommendationHistory("data/stock-changes/history/contrarian").catch(() => []);
  const dates = extra.length ? [...new Set([...(rankingDates ?? []), ...extra])].sort().reverse() : rankingDates;
  const requested = typeof query.date === "string" ? query.date : undefined;
  const date = requested ?? dates?.[0];
  const now = new Date();
  const replay = date && extra.includes(date) && !rankingDates?.includes(date) ? await readContrarian(date) : null;
  const replayPerformance = replay ? await loadContrarianPerformance(replay.date, replay.rows.map(r => r.code), now, cachedKrxRange) : null;
  const snapshotPromise = date && dates?.includes(date) ? readRecommendationHistory(date, directory).catch(() => null) : Promise.resolve(null);
  const [snapshot, performance, verification] = await Promise.all([
    snapshotPromise,
    snapshotPromise.then(value => value && loadRecommendationPerformance(value, now, cachedKrxRange)),
    replay ? null : loadVerificationReport(period, date, now).catch(() => null),
  ]);
  const archived = snapshot && performance && verification && !verification.selected
    ? await archivedMarketPerformance(snapshot, performance) : null;
  const followUp = snapshot && performance ? { basis: snapshot.date, data: performance } : undefined;

  return <div>
    <Link href={weekly ? "/stock-changes?period=5" : "/stock-changes"} className="mb-3 inline-block text-sm text-zinc-300 hover:underline">종목 변화 레이더</Link>
    <PageHeader title="날짜별 매수·매도 순위" description="각 거래일에 저장된 매수·매도 상위 10개와 추천 후 주가 변화를 확인합니다." />
    <nav aria-label="저장 순위 비교 기간" className="mb-4 flex gap-2">
      {([["1", "하루"], ["5", "5거래일"]] as const).map(([value, label]) =>
        <Link key={value} href={value === "5" ? "/stock-changes/history?period=5" : "/stock-changes/history"}
          aria-current={period === value ? "page" : undefined}
          className={`rounded-md border px-4 py-2 text-sm font-medium ${period === value
            ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-200" : "border-white/15 text-zinc-300 hover:border-white/30"}`}>
          {label}
        </Link>)}
    </nav>
    <RankingPerformanceSummary period={period} />
    {dates && dates.length > 0 && <form action="/stock-changes/history" className="mb-4 flex flex-wrap items-end gap-2">
      {weekly && <input type="hidden" name="period" value={period} />}
      <label className="grid min-w-40 gap-1 text-xs text-zinc-400">거래일
        <select name="date" defaultValue={date && dates.includes(date) ? date : dates[0]} className="h-10 rounded-lg border border-white/15 bg-[#0f151d] px-3 text-sm text-zinc-100">
          {dates.map(session => <option key={session} value={session}>{session}{extra.includes(session) && !rankingDates?.includes(session) ? " · 역발상 복원" : ""}</option>)}
        </select>
      </label>
      <button className="h-10 rounded-lg bg-emerald-400 px-4 text-sm font-semibold text-[#092019] hover:bg-emerald-300">조회</button>
    </form>}
    {!replay && <VerifiedPerformance report={verification} archived={archived} date={date} reconstructed={snapshot?.reconstructed} now={now} />}
    {replay ? <>
      <p className="mb-3 text-sm text-zinc-400">당시 원자료로 다시 계산한 역발상 매수 기록입니다. 실제 공개 순위의 성과 집계에서는 제외합니다.</p>
      <ContrarianPanel date={replay.date} capturedAt={replay.capturedAt} performance={replayPerformance} />
    </> : snapshot ? <>
      <DataFreshness basis={snapshot.date} updatedAt={snapshot.savedAt} basisDetail={`KRX 정규장 15:30 KST 종가 · 비교일 ${snapshot.previous}`}
        updateDetail={snapshot.reconstructed ? "검증된 저장 자료로 복원한 순위" : "순위 저장 시각"} />
      <p className="mb-3 text-sm text-zinc-400">{weekly ? "5거래일 종가 비교" : "두 거래일 종가 비교"} {number.format(snapshot.compared)}종목</p>
      {weekly && <MarketContextCards cards={snapshot.context ?? []} weekly />}
      {!weekly && <ContrarianPanel date={snapshot.date} capturedAt={snapshot.capturedAt} performance={performance?.nextClose ?? null} />}
      <SectorLeaders data={snapshot.sectorLeadership} period={period} />
      {snapshot.sectorLeadership && <SectorPerformance leadership={snapshot.sectorLeadership} performance={performance} />}
      {performance ? <PerformanceSummary basis={snapshot.date} data={performance}
        buy={snapshot.recommendations.buy.map(row => row.stock.code)} sell={snapshot.recommendations.sell.map(row => row.stock.code)} />
        : <p role="status" className="mb-3 text-sm text-zinc-400">성과 기준 거래일을 확인할 수 없습니다.</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <RecommendationList side="buy" rows={snapshot.recommendations.buy} onlyConfirmed={false} streakAvailable={snapshot.streakAvailable} followUp={followUp} period={period} />
        <RecommendationList side="sell" rows={snapshot.recommendations.sell} onlyConfirmed={false} streakAvailable={snapshot.streakAvailable} followUp={followUp} period={period} />
      </div>
    </> : <p role="status" className="rounded-lg border border-white/10 px-4 py-3 text-sm text-zinc-300">
      {!dates || (date && dates.includes(date)) ? "저장된 순위를 불러올 수 없습니다." :
        requested ? "선택한 거래일의 순위 기록이 없습니다." : "저장된 순위가 아직 없습니다."}
    </p>}
  </div>;
}
