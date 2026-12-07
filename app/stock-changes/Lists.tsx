"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { StockChartButton } from "@/components/StockChartProvider";
import type { Watchlist } from "@/lib/stock-changes/publication";
import { signed, type Signal } from "@/lib/stock-changes/rank";
import { holdingCodes, holdingsRisk, type Recommendation } from "@/lib/stock-changes/recommendations";
import type { Confirmation } from "@/lib/stock-changes/watchlist";

const number = new Intl.NumberFormat("ko-KR");
const time = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short" });
const colors = { up: "text-rose-300", down: "text-sky-300", neutral: "text-zinc-300" };
const states = { confirmed: "종가 확인 충족", failed: "종가 확인 미충족", missing: "종가·지수 확인 대기" };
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

function Rows({ rows, review }: { rows: Recommendation[]; review?: Watchlist["review"] }) {
  return <ol className="divide-y divide-white/10">
    {rows.map(({ side, stock, rank, score, supportCount, reasons, opposing }) => {
      const outcome: Confirmation | undefined = review?.[stock.code];
      return <li key={stock.code} value={rank} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 px-4 py-3.5 sm:px-5">
        <span aria-label={`${rank}위`} className="text-sm font-semibold tabular-nums text-zinc-400">{rank}</span>
        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2"><StockChartButton code={stock.code} name={stock.name} /><span className="text-xs text-zinc-400">{stock.code}</span></div>
            <span className={`text-sm font-semibold tabular-nums ${side === "buy" ? colors.up : colors.down}`}>{score.toFixed(1)}점</span>
          </div>
          <p className="mt-1 flex flex-wrap gap-x-2 text-xs tabular-nums text-zinc-300">
            <span>{stock.market}{stock.sector ? ` · ${stock.sector}` : ""}</span>
            <span>{stock.close != null ? `${number.format(stock.close)}원` : "종가 결측"}</span>
            {stock.change != null && <span className={colors[stock.change > 0 ? "up" : stock.change < 0 ? "down" : "neutral"]}>{signed(stock.change)}</span>}
            <span className="text-zinc-400">근거 영역 {supportCount}개</span>
          </p>
          {review && <p className="mt-2 flex flex-wrap gap-x-2 text-xs tabular-nums text-zinc-300">
            <strong className={outcome?.state === "confirmed" ? "text-emerald-300" : "text-zinc-300"}>
              {outcome ? states[outcome.state] : "확인 자료 없음"}
            </strong>
            {outcome?.close != null && <span>{number.format(outcome.close)}원</span>}
            {outcome?.change != null && <span>종목 {signed(outcome.change)}</span>}
            {outcome?.indexChange != null && <span>{stock.market} {signed(outcome.indexChange)}</span>}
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

function WatchRows({ watch, reviewed }: { watch: Watchlist; reviewed?: boolean }) {
  return <>
    <p className="border-b border-white/10 px-4 py-2 text-xs text-zinc-400 sm:px-5">
      기준 {watch.basis} · 확인 {watch.session} 15:30 KST · {watch.rows.length}종목
    </p>
    <Rows rows={watch.rows} review={reviewed ? watch.review ?? {} : undefined} />
    {!watch.rows.length && <p className={empty}>조건에 맞는 관심종목이 없습니다.</p>}
  </>;
}

export function BuyWatch({ pending, reviewed, published }: { pending: Watchlist | null; reviewed: Watchlist | null; published: boolean }) {
  return <section aria-labelledby="recommendation-buy" className={panel}>
    <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-white/10 px-4 py-3.5 sm:px-5">
      <h2 id="recommendation-buy" className="text-lg font-semibold text-rose-300">장전 관심종목</h2>
      {pending && <span className="text-xs text-zinc-400">{published ? "종가 확인 대기" : "장전 미리보기 · 저장 대기"}</span>}
      {!pending && reviewed && <span className="text-xs text-zinc-400">최근 종가 확인</span>}
    </div>
    {pending && <WatchRows watch={pending} />}
    {reviewed && (pending ? <details className="border-t border-white/10">
      <summary className="cursor-pointer px-4 py-3 text-sm text-zinc-300 sm:px-5">직전 종가 확인 · {reviewed.session}</summary>
      <WatchRows watch={reviewed} reviewed />
    </details> : <WatchRows watch={reviewed} reviewed />)}
    {!pending && !reviewed && <p className={empty}>저장된 장전 관심종목이 없습니다. 다음 장전 저장을 기다립니다.</p>}
  </section>;
}

const holdingsKey = "dashboard.stock-changes.holdings.v1";

export function HoldingsRisk({ candidates, comparable }: { candidates: Recommendation[]; comparable: string[] }) {
  const [codes, setCodes] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [status, setStatus] = useState("");
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    try {
      const saved = holdingCodes(localStorage.getItem(holdingsKey) ?? "");
      setCodes(saved);
      setDraft(saved.join(", "));
    } catch { setStatus("이 브라우저에서 보유 종목을 불러오지 못했습니다."); }
    setLoaded(true);
  }, []);
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = holdingCodes(draft);
    if (draft.trim() && !next.length) {
      setStatus("6자리 종목 코드를 쉼표나 공백으로 구분해 입력해 주세요.");
      return;
    }
    try {
      localStorage.setItem(holdingsKey, next.join(","));
      setCodes(next);
      setDraft(next.join(", "));
      setStatus(`보유 종목 ${next.length}개 저장`);
    } catch { setStatus("이 브라우저에서 보유 종목을 저장하지 못했습니다."); }
  }
  const rows = holdingsRisk(candidates, new Set(codes));
  const verified = new Set(comparable);
  const missing = codes.filter(code => !verified.has(code));
  return <section aria-labelledby="recommendation-sell" className={panel}>
    <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-white/10 px-4 py-3.5 sm:px-5">
      <h2 id="recommendation-sell" className="text-lg font-semibold text-sky-300">보유 종목 위험 점검</h2>
      {loaded && <span className="text-xs tabular-nums text-zinc-400">위험 신호 {rows.length} / 보유 {codes.length}</span>}
    </div>
    <form onSubmit={save} className="grid gap-2 border-b border-white/10 px-4 py-3.5 sm:px-5">
      <label htmlFor="risk-holdings" className="text-xs text-zinc-300">보유 종목 코드 · 이 브라우저에 저장</label>
      <div className="flex gap-2">
        <input id="risk-holdings" value={draft} onChange={event => setDraft(event.target.value)} disabled={!loaded}
          maxLength={1800} placeholder="005930, 000660" className="h-9 min-w-0 flex-1 rounded-md border border-white/15 bg-[#0f151d] px-3 text-sm text-zinc-100" />
        <button disabled={!loaded} className="rounded-md bg-sky-300 px-3 text-sm font-semibold text-slate-900">저장</button>
      </div>
      {status && <p role="status" className="text-xs text-zinc-300">{status}</p>}
    </form>
    {loaded && !codes.length && <p className={empty}>보유 종목 코드를 입력하면 해당 종목의 위험 신호를 확인할 수 있습니다.</p>}
    {loaded && Boolean(codes.length) && !rows.length && codes.length > missing.length && <p className={empty}>종가를 비교할 수 있는 보유 종목에서 위험 점검 기준을 충족한 종목이 없습니다.</p>}
    {missing.length > 0 && <p className="px-4 py-3 text-xs text-amber-200 sm:px-5">기준일 종가 비교 자료 부족 · {missing.join(", ")}</p>}
    <Rows rows={rows} />
  </section>;
}
