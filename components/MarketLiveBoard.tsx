"use client";

import { StockChartButton } from "@/components/StockChartProvider";
import { krxCloseTime } from "@/config/market-calendar";
import { DataFreshness, krxCloseDetail, latestDataTime } from "@/components/DataFreshness";
import { ColorType, createChart, type AreaData, type IChartApi, type ISeriesApi, type Time, type UTCTimestamp, type WhitespaceData } from "lightweight-charts";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { MarketLiveGlobalQuotes } from "@/components/MarketLiveGlobalQuotes";
import { MarketLiveSectorPanels } from "@/components/MarketLiveSectorReplay";
import { MarketLiveSectorStocks, MarketLiveSectorToggle } from "@/components/MarketLiveSectorStocks";
import { formatCompact, formatNumber, formatSigned } from "@/lib/format";
import { marketLiveTradingWindow } from "@/lib/market/market-live-session";
import {
  MARKET_LIVE_SURGE_PCT, MARKET_LIVE_SURGE_TURNOVER_MULTIPLE,
  readMarketLiveSurgeHistory, saveMarketLiveSurgeHistory, updateMarketLiveSurge,
  type MarketLiveSurge, type MarketLiveSurgeRow,
} from "@/lib/market/market-live-surge";
import {
  MARKET_LIVE_POLL_MS,
  MARKET_LIVE_LEADER_LIMIT,
  marketLiveSymbols,
  type MarketLiveBoardData,
  type MarketLiveBuyStrengthStock,
  type MarketLiveIndex,
  type MarketLiveResponse,
  type MarketLiveSector,
  type MarketLiveSectorStock,
  type MarketLiveStock,
} from "@/lib/market/market-live";

const panel = "min-w-0 rounded-xl border border-white/10 bg-[#151a22]";
const action = "rounded-md border border-white/10 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-emerald-400 disabled:opacity-50";
const columnHeader = "whitespace-nowrap px-3 py-2.5 font-medium";
const kstClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const indexNames = { KOSPI: "코스피", KOSDAQ: "코스닥" } as const;
type TradingWindow = NonNullable<ReturnType<typeof marketLiveTradingWindow>>;
const stateLabels: Record<MarketLiveBoardData["state"], { text: string; style: string }> = {
  open: { text: "정규장 운영 중", style: "border-emerald-400/25 bg-emerald-400/10 text-emerald-300" },
  auction: { text: "종가 동시호가", style: "border-amber-400/25 bg-amber-400/10 text-amber-200" },
  closed: { text: "정규장 대기", style: "border-white/10 bg-white/5 text-zinc-300" },
  unconfirmed: { text: "장 운영시간 확인 필요", style: "border-amber-400/25 bg-amber-400/10 text-amber-200" },
};

function clock(iso: string | null): string {
  const time = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(time) ? kstClock.format(time) : "—";
}

function direction(value: number | null) {
  if (value == null || value === 0) return "text-zinc-300";
  return value > 0 ? "text-rose-400" : "text-sky-400";
}

function percent(value: number | null): string {
  return value == null ? "—" : `${formatSigned(value)}%`;
}

function useMarketLiveBoard() {
  const [board, setBoard] = useState<MarketLiveResponse | null>(null);
  const [nowSurge, setNowSurge] = useState<MarketLiveSurge | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const refresh = useRef<() => void>(() => undefined);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let pending: AbortController | null = null;
    let delay = MARKET_LIVE_POLL_MS;
    const history = readMarketLiveSurgeHistory();

    async function load() {
      window.clearTimeout(timer);
      if (!active || document.hidden || pending) return;
      const controller = new AbortController();
      pending = controller;
      setRefreshing(true);
      try {
        const response = await fetch("/api/market-live", { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const value: MarketLiveResponse = await response.json();
        if (!active) return;
        setBoard(value);
        const previousCollection = history.collectedAt;
        setNowSurge(updateMarketLiveSurge(history, value));
        if (history.collectedAt !== previousCollection) saveMarketLiveSurgeHistory(history);
        setFailed(false);
        delay = value.state === "open" || value.state === "auction" ? MARKET_LIVE_POLL_MS : 60_000;
      } catch {
        if (active) setFailed(true);
      } finally {
        pending = null;
        if (active) {
          setRefreshing(false);
          if (!document.hidden) timer = window.setTimeout(load, delay);
        }
      }
    }

    function onVisibility() {
      if (document.hidden) window.clearTimeout(timer);
      else void load();
    }

    refresh.current = () => void load();
    document.addEventListener("visibilitychange", onVisibility);
    void load();
    return () => {
      active = false;
      window.clearTimeout(timer);
      pending?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
      refresh.current = () => undefined;
    };
  }, []);

  return { board, nowSurge, failed, refreshing, refresh: () => refresh.current() };
}

export function MarketLiveBoard() {
  const [sector, setSector] = useState<string | null>(null);
  const { board, nowSurge, failed, refreshing, refresh } = useMarketLiveBoard();
  const sectorStocks = sector == null ? [] : board?.sectorStocks?.filter(stock => stock.sector === sector) ?? [];
  const status = failed
    ? { text: "갱신 실패", style: "border-amber-400/25 bg-amber-400/10 text-amber-200" }
    : board ? stateLabels[board.state] : { text: "장 상태 확인 중", style: "border-white/10 bg-white/5 text-zinc-300" };
  const closed = board?.state === "closed";
  const session = board && marketLiveTradingWindow(board.date);
  const statusText = !failed && closed ? board.note ?? status.text : status.text;
  const latestQuote = latestDataTime([
    ...(board?.indexes.map(index => index.asOf) ?? []),
    ...(board?.sectors.map(sector => sector.asOf) ?? []),
    ...(board?.leaders.map(stock => stock.asOf) ?? []),
    ...(board?.surgeLeaders?.map(stock => stock.asOf) ?? []),
    ...(nowSurge?.rows.map(stock => stock.asOf) ?? []),
  ]);

  return (
    <div className="space-y-5">
      <DataFreshness basis={closed && latestQuote ? board.date : latestQuote}
        basisDetail={closed ? krxCloseDetail(board.date) : "KRX 정규장 시세"} updatedAt={latestQuote ? board?.updatedAt : null} />
      <section className={`${panel} px-4 py-3`} aria-label="거래 및 수신 상태">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${status.style}`} aria-live="polite">
              <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />{statusText}
            </span>
            <span className="text-xs text-zinc-400">KRX 정규장{session ? ` ${tradingRange(session.openAt, session.closeAt)}` : ""} · 네이버페이 증권 / KRX Open API · 한국시간(KST)</span>
          </div>
          <button type="button" className={action} onClick={refresh} disabled={refreshing} aria-busy={refreshing}>
            {refreshing ? "갱신 중" : "새로고침"}
          </button>
        </div>
        {board && (
          <dl className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-xs tabular-nums">
            <div className="flex gap-1.5"><dt className="text-zinc-400">비교 종가</dt><dd>{board.baselineDate ? `${board.baselineDate} KRX ${krxCloseTime(board.baselineDate)}` : "직전 거래일 KRX 정규장 종가 미확인"}</dd></div>
          </dl>
        )}
        {failed && <p className="mt-2 text-xs text-amber-200" role="status">{board ? "시세를 갱신하지 못해 이전 수신 자료를 표시합니다." : "시세를 불러오지 못했습니다. 새로고침으로 다시 조회할 수 있습니다."}</p>}
        {board?.note && (failed || !closed) && <p className="mt-2 text-xs text-zinc-300">{board.note}</p>}
        {!!board?.warnings.length && <ul className="mt-2 list-inside list-disc space-y-1 text-xs text-amber-200">{board.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      </section>

      <section aria-label="코스피·코스닥 장중 지수" className="grid gap-4 sm:grid-cols-2">
        {marketLiveSymbols.map((symbol) => (
          <IndexCard key={symbol} symbol={symbol} index={board?.indexes.find((item) => item.symbol === symbol)}
            loading={!board && refreshing} closed={closed} session={session} />
        ))}
      </section>

      <MarketLiveGlobalQuotes />
      <BreadthPanel breadth={board?.breadth} priceBasis={closed ? krxCloseDetail(board.date) : undefined} />
      <MarketLiveSectorPanels live={board?.state === "open" || board?.state === "auction"} closed={closed} />

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <SectorPanel sectors={board?.sectors ?? []} closed={closed} selected={sector}
          stocks={sectorStocks} onToggle={name => setSector(current => current === name ? null : name)} />
        <LeaderPanel board={board} nowSurge={nowSurge} loading={!board && refreshing} failed={failed} closed={closed} />
      </div>
    </div>
  );
}

function IndexCard({ symbol, index, loading, closed, session }: {
  symbol: MarketLiveIndex["symbol"]; index: MarketLiveIndex | undefined; loading: boolean; closed: boolean; session: TradingWindow | null;
}) {
  const change = index?.changePct ?? null;
  const marketBreadth = index?.breadth;
  const closing = closed && index?.price != null;
  return (
    <article className={`${panel} overflow-hidden`}>
      <div className="px-4 pb-2 pt-4">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">{indexNames[symbol]}</h2>
          <span className="text-xs tabular-nums text-zinc-400">{closed ? "종가" : "시세"} {clock(index?.asOf ?? null)}</span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-0.5 tabular-nums">
          <p className="text-2xl font-semibold tracking-tight">{index?.price == null ? "—" : formatNumber(index.price)}</p>
          <p className={`text-sm font-semibold ${direction(change)}`}>{percent(change)}</p>
        </div>
        {(marketBreadth || index?.turnover != null) && (
          <dl className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs tabular-nums">
            {index?.turnover != null && <div className="flex gap-1"><dt className="text-zinc-400">거래대금</dt><dd>{formatCompact(index.turnover, "")}원</dd></div>}
            {marketBreadth && <>
              <div className="flex gap-1"><dt className="text-zinc-400">상승</dt><dd className="text-rose-400">{formatNumber(marketBreadth.advancers, 0)}</dd></div>
              <div className="flex gap-1"><dt className="text-zinc-400">보합</dt><dd>{formatNumber(marketBreadth.unchanged, 0)}</dd></div>
              <div className="flex gap-1"><dt className="text-zinc-400">하락</dt><dd className="text-sky-400">{formatNumber(marketBreadth.decliners, 0)}</dd></div>
            </>}
          </dl>
        )}
      </div>
      {index && session && index.points.length > 0 ? (
        <IntradayChart symbol={symbol} points={index.points} change={change} closing={closing} session={session} />
      ) : (
        <div className="flex h-36 items-center justify-center border-t border-white/5 px-3 text-center text-xs text-zinc-400">
          {loading ? "지수를 불러오는 중입니다." : "장중 추이를 표시할 시세가 부족합니다."}
        </div>
      )}
    </article>
  );
}

function chartClock(time: Time): string {
  return typeof time === "number" ? kstClock.format(time * 1000).slice(0, 5) : "";
}

function tradingRange(openAt: number, closeAt: number) {
  return `${kstClock.format(openAt).slice(0, 5)}–${kstClock.format(closeAt).slice(0, 5)}`;
}

function IntradayChart({ symbol, points, change, closing, session: { openAt, closeAt } }: {
  symbol: MarketLiveIndex["symbol"]; points: MarketLiveIndex["points"]; change: number | null; closing: boolean; session: TradingWindow;
}) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Area"> | null>(null);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const instance = createChart(element, {
      autoSize: true,
      height: 144,
      layout: { background: { type: ColorType.Solid, color: "#151a22" }, textColor: "#a1a1aa", fontSize: 10 },
      grid: { vertLines: { visible: false }, horzLines: { color: "rgba(255,255,255,0.07)" } },
      rightPriceScale: { borderColor: "rgba(255,255,255,0.08)" },
      timeScale: {
        borderColor: "rgba(255,255,255,0.08)", timeVisible: true, secondsVisible: false,
        tickMarkFormatter: chartClock, lockVisibleTimeRangeOnResize: true, minBarSpacing: 0.1,
      },
      localization: { timeFormatter: chartClock },
      handleScale: false,
      handleScroll: false,
    });
    chart.current = instance;
    series.current = instance.addAreaSeries({ lineWidth: 2, lastValueVisible: false, priceLineVisible: false });
    return () => {
      series.current = null;
      chart.current = null;
      instance.remove();
    };
  }, []);

  useEffect(() => {
    const color = change == null || change === 0 ? "#a1a1aa" : change > 0 ? "#fb7185" : "#38bdf8";
    const data = new Map<UTCTimestamp, AreaData<UTCTimestamp> | WhitespaceData<UTCTimestamp>>();
    const start = openAt / 1000 as UTCTimestamp;
    const end = closeAt / 1000 as UTCTimestamp;
    for (let time = start; time <= end; time = (time + 60) as UTCTimestamp) data.set(time, { time });
    for (const point of points) {
      const time = (Math.floor(Date.parse(point.time) / 60_000) * 60) as UTCTimestamp;
      if (data.has(time) && Number.isFinite(point.value)) data.set(time, { time, value: point.value });
    }
    series.current?.applyOptions({
      lineColor: color, topColor: `${color}33`, bottomColor: `${color}00`, pointMarkersVisible: points.length === 1,
    });
    series.current?.setData([...data.values()]);
    const last = data.get(end);
    series.current?.setMarkers(closing && last && "value" in last ? [{ time: end, position: "aboveBar", color, shape: "circle", text: "종가" }] : []);
    // Keep the full scheduled range visible while the latest actual print is still near the open.
    chart.current?.timeScale().setVisibleLogicalRange({ from: -1, to: data.size });
  }, [points, change, closing, openAt, closeAt]);

  const range = tradingRange(openAt, closeAt);
  return <div ref={host} className="h-36 w-full" role="img" aria-label={`${indexNames[symbol]} KRX 정규장 지수 추이 ${range} KST`} />;
}

function BreadthPanel({ breadth, priceBasis }: { breadth: MarketLiveBoardData["breadth"] | undefined; priceBasis?: string }) {
  const groups = [
    { name: "상승", count: breadth?.up, text: "text-rose-400", bar: "bg-rose-400" },
    { name: "보합", count: breadth?.flat, text: "text-zinc-300", bar: "bg-zinc-500" },
    { name: "하락", count: breadth?.down, text: "text-sky-400", bar: "bg-sky-400" },
  ];
  return (
    <section className={`${panel} grid gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:items-center`} aria-labelledby="market-live-breadth">
      <div>
        <h2 id="market-live-breadth" className="text-sm font-semibold">상승·하락 종목 수</h2>
        <p className="mt-1 text-xs text-zinc-400">코스피200·코스닥150 구성 종목{priceBasis ? ` · ${priceBasis}` : ""}{breadth?.total ? ` · 비교 가능 ${breadth.compared}/${breadth.total}` : ""}</p>
      </div>
      <div>
        <dl className="mb-2 flex items-center justify-between gap-2 text-xs tabular-nums">
          {groups.map((group) => <div className="flex items-baseline gap-1.5" key={group.name}><dt className="text-zinc-300">{group.name}</dt><dd className={`font-semibold ${group.text}`}>{breadth?.compared ? group.count : "—"}</dd></div>)}
        </dl>
        <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
          {!!breadth?.compared && groups.map((group) => !!group.count && <span key={group.name} className={group.bar} style={{ flexGrow: group.count }} />)}
        </div>
      </div>
    </section>
  );
}

function SectorPanel({ sectors, closed, selected, stocks, onToggle }: {
  sectors: MarketLiveSector[]; closed: boolean; selected: string | null; stocks: MarketLiveSectorStock[];
  onToggle: (name: string) => void;
}) {
  const [risingFirst, setRisingFirst] = useState(true);
  const ranked = [...sectors].sort((a, b) => {
    if (a.changePct == null) return b.changePct == null ? a.name.localeCompare(b.name, "ko") : 1;
    if (b.changePct == null) return -1;
    return risingFirst ? b.changePct - a.changePct : a.changePct - b.changePct;
  });
  return (
    <section className={panel} aria-labelledby="market-live-sectors">
      <div className="flex flex-wrap items-start justify-between gap-2 px-4 py-3.5">
        <div>
          <h2 id="market-live-sectors" className="font-semibold">섹터 등락률</h2>
          <p className="mt-1 text-xs text-zinc-400">코스피200·코스닥150 · {closed ? "KRX 종가 등락률의 섹터별 동일가중 평균" : "섹터별 비교 가능 종목의 동일가중 평균"}</p>
        </div>
        <button type="button" className={action} onClick={() => setRisingFirst((value) => !value)} aria-label={risingFirst ? "하락률이 큰 섹터부터 정렬" : "상승률이 큰 섹터부터 정렬"}>
          {risingFirst ? "상승순 ↓" : "하락순 ↑"}
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs tabular-nums">
          <thead className="border-y border-white/[0.08] bg-white/[0.025] text-zinc-400">
            <tr><th scope="col" className={columnHeader}>섹터</th><th scope="col" className={`${columnHeader} text-right`}>등락률</th><th scope="col" className={`${columnHeader} text-right`}>상승/비교(전체)</th><th scope="col" className={`${columnHeader} text-right`}>시세 시각</th></tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06]">
            {ranked.map((sector) => (
              <Fragment key={sector.name}>
              <tr onClick={() => onToggle(sector.name)} className="cursor-pointer hover:bg-white/[0.04]">
                <th scope="row" className="px-3 py-2.5 font-medium">
                  <MarketLiveSectorToggle name={sector.name} expanded={selected === sector.name}
                    controls="market-live-sector-stocks" onToggle={() => onToggle(sector.name)} />
                </th>
                <td className={`whitespace-nowrap px-3 py-2.5 text-right font-semibold ${direction(sector.changePct)}`}>{percent(sector.changePct)}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right text-zinc-300" title={`비교 가능 ${sector.compared} / 전체 ${sector.total} 종목`}>{sector.up}/{sector.compared} <span className="text-zinc-500">({sector.total})</span></td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right text-zinc-400">{clock(sector.asOf)}</td>
              </tr>
              {selected === sector.name && <tr><td colSpan={4} className="bg-black/15 p-2.5">
                <MarketLiveSectorStocks id="market-live-sector-stocks" name={sector.name}
                  stocks={stocks} showQuoteTime priceLabel={closed ? "종가" : "현재가"} />
              </td></tr>}
              </Fragment>
            ))}
            {!ranked.length && <EmptyRow columns={4} text="표시할 장중 섹터 등락률이 없습니다." />}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const leaderFilters = { all: "전체", KOSPI: "코스피", KOSDAQ: "코스닥" } as const;
const surgeThresholds = [5, 10, 15] as const;
type LeaderMode = "leaders" | "surge" | "nowSurge" | "buyStrength";
type LeaderRow = MarketLiveStock & Partial<Pick<MarketLiveBuyStrengthStock, "marketCap" | "buyStrengthPct">>;
const leaderColumn = "whitespace-nowrap px-2 py-2.5 font-medium";
const leaderModeButton = `${action} aria-pressed:border-emerald-400/25 aria-pressed:bg-emerald-400/15 aria-pressed:text-emerald-200`;

function LeaderPanel({ board, nowSurge, loading, failed, closed }: {
  board: MarketLiveResponse | null;
  nowSurge: MarketLiveSurge | null;
  loading: boolean;
  failed: boolean;
  closed: boolean;
}) {
  const [market, setMarket] = useState<keyof typeof leaderFilters>("all");
  const [mode, setMode] = useState<LeaderMode>("leaders");
  const [surgeThreshold, setSurgeThreshold] = useState<(typeof surgeThresholds)[number]>(5);
  const buyStrengthLeaders = board?.buyStrengthLeaders;
  const baselineDate = board?.baselineDate;
  const showSurges = mode === "surge";
  const showNowSurge = mode === "nowSurge";
  const showBuyStrength = mode === "buyStrength" && buyStrengthLeaders !== undefined;
  const showTurnover = !closed || showBuyStrength;
  const rows = showSurges ? board?.surgeLeaders : showBuyStrength ? buyStrengthLeaders : board?.leaders;
  const ranked: LeaderRow[] = (rows ?? []).filter(stock =>
    (market === "all" || stock.market === market) && (!showSurges || stock.changePct >= surgeThreshold),
  ).slice(0, MARKET_LIVE_LEADER_LIMIT);
  const priceLabel = closed ? "종가" : "현재가";
  const timeLabel = closed ? "가격 기준 시각" : "시세 시각";
  let description = closed ? "KRX 정규장 종가 상승률 상위" : "상승 종목 중 누적 거래대금 상위";
  let emptyText = closed ? "표시할 정규장 종가 상승 종목이 없습니다." : "표시할 장중 주도주가 없습니다.";
  if (showSurges) {
    description = closed ? "직전 KRX 종가 대비 정규장 마감 상승률 상위" : "직전 KRX 종가 대비 장중 상승률 상위";
    const hasComparisons = board?.sectorStocks?.some(stock => stock.changePct != null && (market === "all" || stock.market === market));
    emptyText = hasComparisons
      ? `+${surgeThreshold}% 이상 상승한 종목이 없습니다.`
      : "KRX 시세와 비교 종가를 함께 확인한 종목이 없습니다.";
  }
  if (showBuyStrength) {
    description = closed ? "KRX 정규장 종가 상승 종목의 시총 대비 매수강도 상위" : "상승 종목 중 시총 대비 매수강도 상위";
    emptyText = closed ? "정규장 마감 거래대금과 기준 시가총액이 확인된 상승 종목이 없습니다." : "거래대금과 기준 시가총액이 확인된 상승 종목이 없습니다.";
  }
  if (showNowSurge) description = `KRX 정규장 연속매매 · 최근 5분 +${MARKET_LIVE_SURGE_PCT}% 이상`;
  return (
    <section className={`${panel} @container`} aria-labelledby="market-live-leaders">
      <div className="flex flex-wrap items-start justify-between gap-2 px-4 py-3.5">
        <div>
          <h2 id="market-live-leaders" className="font-semibold">{closed ? "정규장 주도주" : "장중 주도주"}</h2>
          <p className="mt-1 text-xs text-zinc-400">코스피200·코스닥150 · {description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="주도주 보기">
            <button type="button" onClick={() => setMode("leaders")} aria-pressed={!showSurges && !showNowSurge && !showBuyStrength} className={leaderModeButton}>
              {closed ? "상승률" : "거래대금"}
            </button>
            <button type="button" onClick={() => setMode("surge")} aria-pressed={showSurges} className={leaderModeButton}>
              급등주
            </button>
            <button type="button" onClick={() => setMode("nowSurge")} aria-pressed={showNowSurge} className={leaderModeButton}>
              지금 급등
            </button>
            {buyStrengthLeaders !== undefined && (
              <button type="button" onClick={() => setMode(current => current === "buyStrength" ? "leaders" : "buyStrength")} aria-pressed={showBuyStrength} className={leaderModeButton}>
                시총 대비 매수강도
              </button>
            )}
          </div>
          <div className="flex rounded-md border border-white/10 p-0.5" role="group" aria-label="주도주 시장 선택">
            {(Object.keys(leaderFilters) as (keyof typeof leaderFilters)[]).map((value) => (
              <button key={value} type="button" onClick={() => setMarket(value)} aria-pressed={market === value} className={`rounded px-2 py-1 text-xs focus-visible:outline-2 focus-visible:outline-emerald-400 ${market === value ? "bg-emerald-400/15 font-semibold text-emerald-200" : "text-zinc-400 hover:text-zinc-100"}`}>
                {leaderFilters[value]}
              </button>
            ))}
          </div>
        </div>
        {showSurges && (
          <div className="flex basis-full flex-wrap items-center gap-1.5" role="group" aria-label="급등주 최소 상승률">
            <span className="mr-1 text-xs text-zinc-400">최소 상승률</span>
            {surgeThresholds.map(value => (
              <button key={value} type="button" onClick={() => setSurgeThreshold(value)} aria-pressed={surgeThreshold === value} className={leaderModeButton}>
                +{value}% 이상
              </button>
            ))}
          </div>
        )}
        {showBuyStrength && (
          <p className="basis-full text-xs leading-relaxed text-zinc-400">
            KRX 정규장{closed ? " 마감" : ""} 누적 거래대금 ÷ 직전 거래일 시가총액. 전체 거래대금으로 상승 종목의 매수강도를 추정합니다.
            {baselineDate && <span className="mt-1 block">시총 기준 {baselineDate} KRX 정규장 {krxCloseTime(baselineDate)} KST</span>}
          </p>
        )}
      </div>
      {showNowSurge ? (
        <NowSurgeTable surge={nowSurge} market={market} state={board?.state} loading={loading} failed={failed} />
      ) : <div className="overflow-x-auto">
        <table role="table" className="block w-full text-left text-xs tabular-nums @min-[34rem]:table">
          <thead role="rowgroup" className="hidden border-y border-white/[0.08] bg-white/[0.025] text-zinc-400 @min-[34rem]:table-header-group">
            <tr role="row" className="text-right">
              <th scope="col" className={`${leaderColumn} text-left`}>종목</th>
              <th scope="col" className={leaderColumn}>{priceLabel}</th>
              <th scope="col" aria-sort={showSurges || (closed && !showBuyStrength) ? "descending" : undefined} className={leaderColumn}>등락률</th>
              {showTurnover && <th scope="col" aria-label={closed ? "정규장 거래대금" : undefined} className={leaderColumn}>거래대금</th>}
              {showBuyStrength && <>
                <th scope="col" className={leaderColumn}>시가총액</th>
                <th scope="col" aria-sort="descending" className={leaderColumn}>매수강도</th>
              </>}
              <th scope="col" aria-label={timeLabel} className={leaderColumn}>{closed ? "기준 시각" : timeLabel}</th>
            </tr>
          </thead>
          <tbody role="rowgroup" className="block divide-y divide-white/[0.06] border-t border-white/[0.08] @min-[34rem]:table-row-group @min-[34rem]:border-t-0">
            {ranked.map((stock) => (
              <tr role="row" key={stock.code}
                className="grid grid-cols-3 gap-x-2 gap-y-2 px-3 py-2.5 @min-[34rem]:table-row @min-[34rem]:p-0">
                <th scope="row" role="rowheader" title={stock.sector}
                  className="col-span-3 whitespace-nowrap text-left font-medium text-zinc-100 @min-[34rem]:px-2 @min-[34rem]:py-2.5">
                  <StockChartButton code={stock.code} name={stock.name} />
                </th>
                <LeaderValue label={priceLabel}>{formatNumber(stock.price, 0)}원</LeaderValue>
                <LeaderValue label="등락률" tone={`font-semibold ${direction(stock.changePct)}`}>{percent(stock.changePct)}</LeaderValue>
                {showTurnover && <LeaderValue label={closed ? "정규장 거래대금" : "거래대금"}>{stock.turnover == null ? "—" : `${formatCompact(stock.turnover, "")}원`}</LeaderValue>}
                {showBuyStrength && <>
                  <LeaderValue label="시가총액">{stock.marketCap == null ? "—" : `${formatCompact(stock.marketCap, "")}원`}</LeaderValue>
                  <LeaderValue label="매수강도" tone="font-semibold text-emerald-200">{stock.buyStrengthPct == null ? "—" : `${formatNumber(stock.buyStrengthPct, 3)}%`}</LeaderValue>
                </>}
                <LeaderValue label={timeLabel} tone="text-zinc-400">{clock(stock.asOf)}</LeaderValue>
              </tr>
            ))}
            {!ranked.length && <EmptyRow columns={showBuyStrength ? 7 : closed ? 4 : 5}
              text={loading ? "종목 시세를 불러오는 중입니다." : emptyText} />}
          </tbody>
        </table>
      </div>}
    </section>
  );
}

function NowSurgeTable({ surge, market, state, loading, failed }: {
  surge: MarketLiveSurge | null;
  market: keyof typeof leaderFilters;
  state: MarketLiveResponse["state"] | undefined;
  loading: boolean;
  failed: boolean;
}) {
  if (loading || failed || state !== "open") {
    const message = loading ? "종목 시세를 불러오는 중입니다." : failed ? "최신 시세를 받으면 급등 탐지를 재개합니다." : "KRX 정규장 연속매매 중에 확인할 수 있습니다.";
    return <p className="border-t border-white/10 px-4 py-7 text-center text-xs text-zinc-400">{message}</p>;
  }
  const compared = market === "all" ? (surge?.compared.KOSPI ?? 0) + (surge?.compared.KOSDAQ ?? 0) : surge?.compared[market] ?? 0;
  const rows = surge?.rows.filter(row => market === "all" || row.market === market).slice(0, MARKET_LIVE_LEADER_LIMIT) ?? [];
  return (
    <>
      <p className="px-4 pb-3 text-xs leading-relaxed text-zinc-400">
        거래 급증은 최근 5분 거래대금이 직전 15분의 5분당 평균 대비 {MARKET_LIVE_SURGE_TURNOVER_MULTIPLE}배 이상일 때, 상승 지속은 최근 1분도 올랐을 때 표시합니다.
        {compared > 0 && <span className="ml-2 whitespace-nowrap">5분 비교 {compared}종목</span>}
      </p>
      <div className="overflow-x-auto">
        <table aria-label="최근 5분 급등주" role="table" className="block w-full text-left text-xs tabular-nums @min-[34rem]:table">
          <thead role="rowgroup" className="hidden border-y border-white/[0.08] bg-white/[0.025] text-zinc-400 @min-[34rem]:table-header-group">
            <tr role="row" className="text-right">
              <th scope="col" className={`${leaderColumn} text-left`}>종목</th>
              <th scope="col" className={leaderColumn}>현재가</th>
              <th scope="col" aria-sort="descending" className={leaderColumn}>5분 상승률</th>
              <th scope="col" className={leaderColumn}>5분 거래대금</th>
              <th scope="col" className={leaderColumn}>1분 흐름</th>
              <th scope="col" className={leaderColumn}>시세 시각</th>
            </tr>
          </thead>
          <tbody role="rowgroup" className="block divide-y divide-white/[0.06] border-t border-white/[0.08] @min-[34rem]:table-row-group @min-[34rem]:border-t-0">
            {rows.map(stock => <NowSurgeRow key={stock.code} stock={stock} />)}
            {!rows.length && <EmptyRow columns={6} text={compared
              ? `최근 5분간 +${MARKET_LIVE_SURGE_PCT}% 이상 상승한 종목이 없습니다.`
              : "최근 5분간 비교에 필요한 장중 시세가 쌓이면 급등 종목을 찾습니다."} />}
          </tbody>
        </table>
      </div>
    </>
  );
}

function NowSurgeRow({ stock }: { stock: MarketLiveSurgeRow }) {
  const turnoverSurge = stock.turnoverMultiple != null && stock.turnoverMultiple >= MARKET_LIVE_SURGE_TURNOVER_MULTIPLE;
  const continuing = stock.change1m != null && stock.change1m > 0;
  return (
    <tr role="row" className="grid grid-cols-3 gap-x-2 gap-y-2 px-3 py-2.5 @min-[34rem]:table-row @min-[34rem]:p-0">
      <th scope="row" role="rowheader" title={stock.sector} className="col-span-3 whitespace-nowrap text-left font-medium text-zinc-100 @min-[34rem]:px-2 @min-[34rem]:py-2.5">
        <StockChartButton code={stock.code} name={stock.name} />
      </th>
      <LeaderValue label="현재가">
        {formatNumber(stock.price, 0)}원
        <span className="block text-[10px] text-zinc-400">전일 {percent(stock.changePct)}</span>
        {stock.changeFromOpen != null && <span className="block text-[10px] text-zinc-400">시가 {percent(stock.changeFromOpen)}</span>}
      </LeaderValue>
      <LeaderValue label="5분 상승률" tone="font-semibold text-rose-400">{percent(stock.change5m)}</LeaderValue>
      <LeaderValue label="5분 거래대금">
        {stock.turnover5m == null ? "—" : `${formatCompact(stock.turnover5m, "")}원`}
        <span className={`block text-[10px] ${turnoverSurge ? "font-semibold text-amber-200" : "text-zinc-400"}`}>
          {stock.turnoverMultiple == null ? "배수 미확인" : `${formatNumber(stock.turnoverMultiple, 1)}배${turnoverSurge ? " · 급증" : ""}`}
        </span>
      </LeaderValue>
      <LeaderValue label="1분 흐름" tone={continuing ? "font-semibold text-rose-400" : direction(stock.change1m)}>
        {percent(stock.change1m)}
        <span className="block text-[10px]">{stock.change1m == null ? "비교 대기" : continuing ? "상승 지속" : stock.change1m === 0 ? "보합" : "하락"}</span>
      </LeaderValue>
      <LeaderValue label="시세 시각" tone="text-zinc-400">
        {clock(stock.asOf)}
        <span className="block text-[10px]">포착 {clock(stock.detectedAt)}</span>
      </LeaderValue>
    </tr>
  );
}

function LeaderValue({ label, tone = "text-zinc-200", children }: { label: string; tone?: string; children: ReactNode }) {
  return (
    <td role="cell" className="block @min-[34rem]:table-cell @min-[34rem]:px-2 @min-[34rem]:py-2.5 @min-[34rem]:text-right">
      <span className="mb-0.5 block text-[11px] text-zinc-400 @min-[34rem]:hidden">{label}</span>
      <span className={`whitespace-nowrap ${tone}`}>{children}</span>
    </td>
  );
}

function EmptyRow({ columns, text }: { columns: number; text: string }) {
  return <tr><td colSpan={columns} className="px-3 py-8 text-center text-zinc-400">{text}</td></tr>;
}
