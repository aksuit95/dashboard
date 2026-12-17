"use client";
import { StockChartButton } from "@/components/StockChartProvider";
import { DataFreshness, krxCloseDetail, latestDataTime } from "@/components/DataFreshness";
import { useQuoteBoard } from "@/components/useQuoteBoard";
import { liveQuoteUntil, useReportLiveMenu } from "@/components/LiveMenuStatus";
import { marketLiveRefreshDelay } from "@/lib/market/market-live-refresh";
import { marketLiveTradingWindow, resolveMarketLiveSession } from "@/lib/market/market-live-session";

import { useEffect, useMemo, useState } from "react";
import { formatClock, formatHm, seoulMinutes, seoulSession, sessionLabels, sessionSpans, type SessionKind } from "@/lib/market/kr-session";
import { localDate } from "@/lib/market/market-hours";
import { formatNumber, formatSigned } from "@/lib/format";
import type { SingleStockBoard, SingleStockCard, SingleStockGroup } from "@/lib/sources/single-stock";

const DAY = 24 * 60;

const spanColor: Record<Exclude<SessionKind, "closed">, string> = {
  kr: "bg-sky-500",
  after: "bg-zinc-300",
  nxt: "bg-violet-400",
  us: "bg-amber-400",
};

function isBoard(value: unknown): value is SingleStockBoard {
  if (!value || typeof value !== "object") return false;
  const names = (value as SingleStockBoard).names;
  return Array.isArray(names) && names.every(group => ["KRX_REGULAR_CLOSE", "KRX_REGULAR_LIVE"].includes(group.priceBasis) && /^\d{4}-\d{2}-\d{2}$/.test(group.priceAsOf));
}

function refreshDelay(board: SingleStockBoard, now: number) {
  const session = resolveMarketLiveSession(now);
  if (session.state === "closed" && board.names.every(item =>
    item.priceBasis === "KRX_REGULAR_CLOSE" && item.priceAsOf === session.date && item.price != null)) {
    return Math.max(1000, marketLiveRefreshDelay(session, now));
  }
  return session.state === "open" || session.state === "auction"
    ? Math.max(1000, Math.min(60_000, session.closeAt - now)) : 60_000;
}

function tone(value: number | null): string {
  if (value == null || value === 0) return "text-zinc-200";
  return value > 0 ? "text-rose-400" : "text-sky-400";
}

export function SingleStockBoard() {
  const { board, problem } = useQuoteBoard("/api/single-stock/board", isBoard, refreshDelay);
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const clock = window.setInterval(tick, 1000);
    return () => window.clearInterval(clock);
  }, []);

  const underlying = board?.names.filter(group => group.price != null) ?? [];
  const receivedAt = Date.parse(board?.asOf ?? "");
  const liveUntil = underlying.reduce((latest, group) => {
    if (group.priceBasis !== "KRX_REGULAR_LIVE") return latest;
    const session = marketLiveTradingWindow(group.priceAsOf);
    if (!session) return latest;
    return Math.max(latest, Math.min(liveQuoteUntil(group.priceTime, receivedAt), session.closeAt));
  }, 0);
  useReportLiveMenu("/single-stock", problem ? 0 : liveUntil);
  const liveTime = latestDataTime(underlying.map(group => group.priceTime));
  const priceDate = latestDataTime(underlying.filter(group => group.priceBasis === "KRX_REGULAR_CLOSE").map(group => group.priceAsOf));
  return (
    <div className="space-y-8">
      <DataFreshness basis={liveTime ?? priceDate} updatedAt={underlying.length ? board?.asOf : null}
        basisDetail={liveTime ? "기초종목 · KRX 정규장 시세" : `기초종목 · ${krxCloseDetail(priceDate)}`} />
      <SessionStrip now={now} />
      {problem ? <p className="text-xs text-amber-300">{problem}</p> : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-6">
        {board ? board.names.map((group) => <NameColumn key={group.code} group={group} />) : <Skeleton />}
      </div>
    </div>
  );
}

function SessionStrip({ now }: { now: Date | null }) {
  const date = now ? localDate(now.getTime()) : null;
  const spans = useMemo(() => date ? sessionSpans(date) : [], [date]);
  const session = now ? seoulSession(now, spans) : null;
  const marker = now ? (seoulMinutes(now) / DAY) * 100 : null;
  return (
    <section className="rounded-xl border border-white/10 bg-[#151a22] px-4 py-4">
      <div className="mb-3 flex items-center justify-center gap-3 text-sm">
        <span className="text-zinc-500">현재 (KST)</span>
        <span className="font-semibold tabular-nums">{now ? formatClock(now) : "--:--:--"}</span>
        <span className="rounded-full border border-white/15 px-2 py-0.5 text-[11px] text-zinc-300">{session?.label ?? "확인 중"}</span>
      </div>
      <div className="relative h-3 rounded-full bg-white/5">
        {spans.map((span) => (
          <div
            key={`${span.kind}-${span.start}`}
            className={`absolute ${span.kind === "nxt" ? "bottom-0 h-1" : "top-0 h-full"} ${spanColor[span.kind]}`}
            style={{ left: `${(span.start / DAY) * 100}%`, width: `${((span.end - span.start) / DAY) * 100}%` }}
          />
        ))}
        {marker != null ? <div className="absolute -top-1 h-5 w-px bg-white" style={{ left: `${marker}%` }} /> : null}
      </div>
      <div className="mt-2 flex justify-between text-[10px] tabular-nums text-zinc-600">
        <span>0</span>
        <span>06</span>
        <span>12</span>
        <span>18</span>
        <span>24</span>
      </div>
      <div className="mt-2 flex flex-wrap justify-center gap-x-3 gap-y-1 text-[11px] text-zinc-400">
        {(["kr", "after", "nxt", "us"] as const).map(kind => {
          const ranges = spans.filter(span => span.kind === kind)
            .map(span => formatHm(span.start) + "–" + formatHm(span.end));
          return ranges.length ? <Legend key={kind} kind={kind} text={sessionLabels[kind] + " " + ranges.join(" · ")} /> : null;
        })}
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2 w-3 rounded-sm bg-white/10" />
          휴장
        </span>
      </div>
    </section>
  );
}

function Legend({ kind, text }: { kind: Exclude<SessionKind, "closed">; text: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className={`inline-block h-2 w-3 rounded-sm ${spanColor[kind]}`} />
      {text}
    </span>
  );
}

function NameColumn({ group }: { group: SingleStockGroup }) {
  return (
    <section>
      <div className="mb-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 break-keep">
        <h2 className="shrink-0 whitespace-nowrap text-lg font-medium"><StockChartButton code={group.code} name={group.name} /></h2>
        <p className={`text-right text-sm font-medium tabular-nums ${tone(group.changePct)}`}>
            {group.price == null ? "—" : `₩${formatNumber(group.price, 0)}`} · {group.changePct == null ? "—" : `${formatSigned(group.changePct)}%`}
          </p>
        <p className="col-span-full text-[11px] text-zinc-500">{group.priceAsOf} · {group.priceBasis === "KRX_REGULAR_LIVE" ? `KRX 정규장 현재가${group.priceTime ? ` (${group.priceTime.slice(11, 19)} KST)` : " · 확인 중"}` : `KRX 15:30 종가`} · 전일 대비</p>
        {group.priceNotice ? <p className="col-span-full text-[11px] text-amber-300">{group.priceNotice}</p> : null}
      </div>
      <div className="space-y-3">
        {group.products.map((card) => (
          <ProductCard key={card.code} card={card} />
        ))}
      </div>
    </section>
  );
}

function ProductCard({ card }: { card: SingleStockCard }) {
  const direction = card.change == null ? "" : card.change < 0 ? "▼" : card.change > 0 ? "▲" : "–";
  return (
    <article className="rounded-xl border border-white/10 bg-[#151a22] p-4">
      <div className="flex items-center gap-2">
        <span className="rounded-md border border-white/15 px-1.5 py-0.5 text-[10px] tracking-wide text-zinc-300">{card.brand}</span>
        <h3 className="text-sm text-zinc-300">{card.product}</h3>
      </div>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-x-3 gap-y-1 break-keep">
        <div>
          <p className={`text-3xl font-semibold tabular-nums ${tone(card.change)}`}>
            {card.price == null ? "—" : `₩${formatNumber(card.price, 0)}`}
          </p>
          <p className={`mt-1 text-xs tabular-nums ${tone(card.change)}`}>
            {card.change == null || card.changePct == null
              ? card.error ?? "대비 없음"
              : `${direction} ${formatNumber(Math.abs(card.change), 0)}  ${formatSigned(card.changePct)}% · 전일 대비`}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[11px] text-zinc-500">괴리율</p>
          <p className={`text-xl font-semibold tabular-nums ${tone(card.premium)}`}>
            {card.premium == null ? "—" : `${formatSigned(card.premium)}%`}
          </p>
        </div>
      </div>
      <PremiumBar premium={card.premium} />
    </article>
  );
}

function PremiumBar({ premium }: { premium: number | null }) {
  const clamped = premium == null ? 0 : Math.min(1, Math.max(-1, premium));
  const marker = ((clamped + 1) / 2) * 100;
  const fillLeft = Math.min(50, marker);
  const fillWidth = Math.abs(marker - 50);
  return (
    <div className="mt-4">
      <div className="relative h-1.5 rounded-full bg-white/10">
        {premium != null && fillWidth > 0 ? (
          <div
            className={`absolute top-0 h-full ${premium > 0 ? "bg-rose-400" : "bg-sky-400"}`}
            style={{ left: `${fillLeft}%`, width: `${fillWidth}%` }}
          />
        ) : null}
        <div className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white" style={{ left: `${marker}%` }} />
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-zinc-500">
        <span>할인 -1%</span>
        <span>0 · iNAV</span>
        <span>+1% 할증</span>
      </div>
    </div>
  );
}

function Skeleton() {
  return (
    <>
      <div className="h-80 animate-pulse rounded-xl bg-[#151a22]" />
      <div className="h-80 animate-pulse rounded-xl bg-[#151a22]" />
    </>
  );
}
