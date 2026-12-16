"use client";

import { ColorType, createChart, type Time } from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";
import { TradePeriod, useTradePeriod } from "./TradePeriod";
import { periods } from "@/lib/market/trade-preliminary";
import items from "@/config/korea-trade-items.json";
import { customsTradeSource, tradeSeries, tradeSourceDetails } from "@/lib/market/korea-trade";
import {
  parseTradeItems, tradeBalance, tradeGrowth, tradeItemsPath, tradeMonths,
  type TradeItemsSnapshot, type TradeObservation, type TradeTotalsSnapshot,
} from "@/lib/market/korea-trade-items";

const colors = { exports: "#fbad73", imports: "#80b9ff" };
const amounts = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 });
const collectedAt = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "short" });
const formatAmount = (value: number | null | undefined) => value == null ? "—" : amounts.format(value / 1e8);
const formatGrowth = (value: number | null) => value === null ? "—" : `${value > 0 ? "+" : ""}${amounts.format(value)}%`;

function chartMonth(time: Time | undefined) {
  if (typeof time === "string") return time.slice(0, 7);
  if (typeof time === "object") return `${time.year}-${String(time.month).padStart(2, "0")}`;
  return null;
}

function Chart({ points, onMonth, preliminary }: { preliminary: boolean; points: TradeObservation[]; onMonth: (month: string | null) => void }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current;
    if (!element || !points.length) return;
    const chart = createChart(element, {
      width: element.clientWidth,
      height: element.clientHeight,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#96a4b7" },
      grid: { vertLines: { color: "#242b35" }, horzLines: { color: "#242b35" } },
      rightPriceScale: { borderColor: "#333b46" },
      timeScale: { borderColor: "#333b46" },
      localization: { timeFormatter: (value: Time) => chartMonth(value) ?? "" },
    });
    for (const flow of ["exports", "imports"] as const) {
      if (preliminary && flow === "imports") continue;
      const line = chart.addLineSeries({
        color: colors[flow], lineWidth: 2, pointMarkersVisible: points.length <= 12,
        lastValueVisible: false, priceLineVisible: false,
        priceFormat: { type: "custom", minMove: 0.01, formatter: (value: number) => amounts.format(value) },
      });
      line.setData(points.map(row => {
        const time = `${row.month}-01`;
        return row[flow] === null ? { time } : { time, value: row[flow] / 1e8 };
      }));
    }
    chart.timeScale().fitContent();
    chart.subscribeCrosshairMove(event => onMonth(chartMonth(event.time)));
    const observer = new ResizeObserver(() => {
      chart.applyOptions({ width: element.clientWidth, height: element.clientHeight });
      chart.timeScale().fitContent();
    });
    observer.observe(element);
    return () => { observer.disconnect(); chart.remove(); };
  }, [points, onMonth, preliminary]);

  return <div ref={host} className="h-64 w-full sm:h-80" aria-label={preliminary ? "수출 잠정치 추이 그래프" : "월별 수출입 추이 그래프"} />;
}

type LoadStatus = "loading" | "ready" | "missing" | "error";

async function readTradeFile<T>(path: string, signal: AbortSignal, validate: (value: unknown) => T,
  setValue: (value: T) => void, setStatus: (status: LoadStatus) => void) {
  try {
    const response = await fetch(path, { signal });
    if (response.status === 404) {
      if (!signal.aborted) setStatus("missing");
      return;
    }
    if (!response.ok) throw new Error("수출입 자료 조회 실패");
    const snapshot = validate(await response.json());
    if (!signal.aborted) {
      setValue(snapshot);
      setStatus("ready");
    }
  } catch {
    if (!signal.aborted) setStatus("error");
  }
}

export function KoreaTradeBoard() {
  const trade = useTradePeriod();
  const preliminary = trade.active;
  const windowLabel = preliminary && trade.view ? periods[trade.view.cut] + " 누계" : "";
  const [totals, setTotals] = useState<TradeTotalsSnapshot>();
  const [itemsSnapshot, setItems] = useState<TradeItemsSnapshot>();
  const [totalStatus, setTotalStatus] = useState<LoadStatus>("loading");
  const [itemStatus, setItemStatus] = useState<LoadStatus>("loading");
  const [selected, setSelected] = useState("total");
  const [range, setRange] = useState(12);
  const [hoverMonth, setHoverMonth] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void readTradeFile("/data/market-indicators-live/korea-trade.json", controller.signal, value => {
      const snapshot = value as TradeTotalsSnapshot;
      tradeSeries(snapshot);
      return snapshot;
    }, setTotals, setTotalStatus);
    void readTradeFile(tradeItemsPath, controller.signal, parseTradeItems, setItems, setItemStatus);
    return () => controller.abort();
  }, []);

  const isTotal = selected === "total";
  const product = items.find(item => item.code === selected);
  const status = isTotal ? totalStatus : itemStatus;
  const snapshot = preliminary ? trade.snapshot?.exports : isTotal ? totals : itemsSnapshot;
  const history = preliminary ? trade.view?.points : isTotal ? totals?.points : itemsSnapshot?.items.find(item => item.code === selected)?.points;
  const byMonth = useMemo(() => new Map(history?.map(point => [point.month, point])), [history]);
  const points = useMemo(() => tradeMonths(history ?? [], range), [history, range]);
  const recent = points.at(-1);
  const shown = hoverMonth ? points.find(point => point.month === hoverMonth) ?? recent : recent;
  const period = shown?.month ?? "";
  const select = (value: string) => { setSelected(value); setHoverMonth(null); };

  return (
    <section aria-label="수출입 통계">
      <TradePeriod state={trade} onChange={() => setHoverMonth(null)} />
      {!preliminary && <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="품목 선택">
        {[{ code: "total", label: "전체 상품" }, ...items].map(item => (
          <button key={item.code} type="button" aria-pressed={selected === item.code} onClick={() => select(item.code)}
            className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${selected === item.code ? "border-sky-400/45 bg-sky-400/15 text-sky-100" : "border-white/10 bg-white/[0.03] text-zinc-300 hover:bg-white/10"}`}>
            {item.label}
          </button>
        ))}
      </div>}

      <div className="rounded-xl border border-white/10 bg-[#151a22] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold text-white">{preliminary ? trade.item + " · " + windowLabel + " 수출 잠정치" : (product?.label ?? "전체 상품") + " 월별 추이"}</h2>
            <p className="mt-1 text-xs text-zinc-400">
              {!preliminary && product && `HS ${product.code} · `}한국의 대세계 교역 · 억 달러
            </p>
          </div>
          <div className="flex gap-1 rounded-lg bg-black/20 p-1" role="group" aria-label="조회 기간">
            {[12, 36, 60].map(months => (
              <button key={months} type="button" aria-pressed={range === months}
                onClick={() => { setRange(months); setHoverMonth(null); }}
                className={`rounded-md px-3 py-1.5 text-xs ${range === months ? "bg-white/15 text-white" : "text-zinc-400 hover:bg-white/5"}`}>
                {months / 12}년
              </button>
            ))}
          </div>
        </div>

        {shown && snapshot ? (
          <>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-zinc-400">
              <p className="text-zinc-300">집계월 <time dateTime={period}>{period}</time></p>
              <p>최신 {recent?.month} · 수집 {collectedAt.format(new Date(snapshot.fetchedAt))} KST</p>
            </div>
            <div className={preliminary ? "mb-3 mt-2" : "mb-3 mt-2 grid gap-2 sm:grid-cols-3"}>
              {(preliminary ? ["exports"] as const : ["exports", "imports", "balance"] as const).map(flow => {
                const balance = flow === "balance";
                const label = flow === "exports" ? "수출액" : flow === "imports" ? "수입액" : "무역수지";
                return <div key={flow} className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2.5">
                  <div className="flex items-center gap-2 text-xs text-zinc-300">
                    {!balance && <span className="h-2 w-2 rounded-full" aria-hidden="true" style={{ backgroundColor: colors[flow] }} />}
                    {label}
                  </div>
                  <div className="mt-1 text-lg font-semibold tabular-nums text-white">{formatAmount(balance ? tradeBalance(shown) : shown[flow])}</div>
                  {!balance && <div className="text-xs text-zinc-400">전년 동기 대비 {formatGrowth(tradeGrowth(byMonth, period, flow))}</div>}
                </div>;
              })}
            </div>
            <Chart preliminary={preliminary} points={points} onMonth={setHoverMonth} />
            <details className="mt-4 border-t border-white/10 pt-3">
              <summary className="cursor-pointer text-sm text-zinc-200">{preliminary ? windowLabel + " 수출 잠정치" : "월별"} 데이터 표</summary>
              <div className="mt-3 max-h-96 overflow-auto">
                <table className={`w-full text-right text-xs tabular-nums ${preliminary ? "" : "min-w-[29rem]"}`}>
                  <thead className="sticky top-0 bg-[#151a22] text-zinc-400">
                    <tr>{["집계월", "수출액", "수출 전년비", ...preliminary ? [] : ["수입액", "수입 전년비", "무역수지"]].map(label =>
                      <th key={label} scope="col" className="px-2 py-2 first:text-left">{label}</th>
                    )}</tr>
                  </thead>
                  <tbody>{[...points].reverse().map(point => (
                    <tr key={point.month} className="border-t border-white/5 text-zinc-200">
                      <th scope="row" className="px-2 py-2 text-left font-medium">{point.month}</th>
                      <td className="px-2">{formatAmount(point.exports)}</td>
                      <td className="px-2">{formatGrowth(tradeGrowth(byMonth, point.month, "exports"))}</td>
                      {!preliminary && <>
                        <td className="px-2">{formatAmount(point.imports)}</td>
                        <td className="px-2">{formatGrowth(tradeGrowth(byMonth, point.month, "imports"))}</td>
                        <td className="px-2">{formatAmount(tradeBalance(point))}</td>
                      </>}
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </details>
          </>
        ) : (
          !preliminary && <p role="status" className="my-5 rounded-lg border border-white/10 bg-black/15 p-5 text-sm text-zinc-300">
            {status === "loading" ? "수출입 자료를 불러오고 있습니다."
              : status === "error" ? "저장된 수출입 자료를 확인할 수 없습니다."
              : isTotal ? "월간 전체 수출입 자료를 수집 중입니다."
              : "이 품목의 관세청 자료가 아직 수집되지 않았습니다."}
          </p>
        )}
        {!preliminary && <p className="mt-4 text-xs leading-5 text-zinc-400">
          출처 <a href={tradeSourceDetails((isTotal ? totals : itemsSnapshot)?.source)?.url ?? customsTradeSource} target="_blank" rel="noreferrer" className="underline underline-offset-2">
            {(isTotal ? totals : itemsSnapshot)?.source ?? "관세청 품목별 수출입실적"}
          </a>
          {" · "}수출 FOB · 수입 CIF{!isTotal && " · 메모리 집적회로는 전자집적회로에 포함"}
        </p>}
      </div>
    </section>
  );
}
