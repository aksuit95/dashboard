"use client";

import { ColorType, createChart, CrosshairMode, LineStyle, type Time } from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";
import { tradeIndicators, tradeSeries, tradeSourceDetails } from "@/lib/market/korea-trade";
import { TradePeriod, useTradePeriod, preliminaryUrls } from "./TradePeriod";
import { periods } from "@/lib/market/trade-preliminary";
import config from "@/config/market-indicators.json";
import { krxCloseTime, KR_HOLIDAYS, US_HOLIDAYS } from "@/config/market-calendar";
import { alignIndicator, calendarDates, downsampleAligned, indicatorChange, selectIndicatorRange, validateIndicatorPoints, type AlignedIndicatorPoint, type IndicatorData, type IndicatorDefinition, type IndicatorMetadata, type IndicatorRange, type SupplementalIndicator } from "@/lib/market/indicator-chart";

type StaticIndicator = IndicatorDefinition & { dataPath: string; defaultOn: boolean; hidden: boolean };
type Indicator = IndicatorDefinition & { group: "market" | "trade" | SupplementalIndicator["group"] };
type DataState = Record<string, IndicatorData>;
type Mode = "normalized" | "raw";
type ChartLine = { item: Indicator; points: AlignedIndicatorPoint[]; axis: "left" | "right" };
const staticIndicators = (config as StaticIndicator[]).filter(item => !item.hidden);
const defaults = [...staticIndicators.filter(item => item.defaultOn).map(item => item.id), "exports", "imports"];
const groups = [
  { id: "market", label: "지수·ADR·금리·환율" },
  { id: "liquidity", label: "증시자금" },
  { id: "funds", label: "주식형 펀드" },
  { id: "derivatives", label: "파생 포지션" },
] as const;
const nativeDifferences = [
  { unit: "억 달러", title: "무역수지 증감" },
  { unit: "억원", title: "자금 흐름 증감" },
  { unit: "계약", title: "선물 순매수 증감" },
  { unit: "배", title: "풋·콜 비율 변화" },
] as const;
const ranges: IndicatorRange[] = ["1W", "1M", "3M", "6M", "1Y", "3Y", "5Y"];
const krHolidays = new Set(Object.keys(KR_HOLIDAYS));
const usHolidays = new Set(Object.keys(US_HOLIDAYS));
const noHolidays = new Set<string>();
const dateString = (time: Time | undefined): string | null => {
  if (typeof time === "string") return time;
  if (time && typeof time === "object") return `${time.year}-${String(time.month).padStart(2,"0")}-${String(time.day).padStart(2,"0")}`;
  return null;
};
const formatValue = (item: Indicator, value: number) => {
  const digits = item.unit === "계약" ? 0 : 2;
  const separator = ["조원", "억원", "계약", "억 달러"].includes(item.unit) ? " " : "";
  return `${value.toLocaleString("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits })}${separator}${item.unit}`;
};
const formatTime = (value?: string) => value && Number.isFinite(Date.parse(value)) ? `${new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} KST` : "—";

function staleKrxClose(item: Indicator, entry: IndicatorData | undefined, expected: string | null) {
  return item.group === "market" && item.calendar === "KRX" && Boolean(entry?.meta.asOf && expected && entry.meta.asOf !== expected);
}

function ChartPanel({ title, description, lines, onHover, thresholds = false }: { title: string; description: string; lines: ChartLine[]; onHover: (date: string | null) => void; thresholds?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current;
    if (!element || !lines.length) return;
    const chart = createChart(element, {
      width: element.clientWidth, height: element.clientHeight,
      layout: { background: { type: ColorType.Solid, color: "#151a22" }, textColor: "#a1a1aa" },
      grid: { vertLines: { color: "#242b35" }, horzLines: { color: "#242b35" } },
      leftPriceScale: { visible: lines.some(line => line.axis === "left"), borderColor: "#333b46" },
      rightPriceScale: { visible: lines.some(line => line.axis === "right"), borderColor: "#333b46" },
      timeScale: { borderColor: "#333b46", timeVisible: false, minBarSpacing: 0.05 },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: "#71717a", style: LineStyle.Dashed }, horzLine: { color: "#71717a", style: LineStyle.Dashed } },
      handleScroll: false, handleScale: false,
    });
    lines.forEach((entry, index) => {
      const line = chart.addLineSeries({ color: entry.item.color, pointMarkersVisible: entry.item.group === "trade", pointMarkersRadius: 3, lineWidth: 2, priceLineVisible: false, lastValueVisible: false, priceScaleId: entry.axis, priceFormat: { type: "price", precision: 2, minMove: 0.01 },
        ...(thresholds && index === 0 ? { autoscaleInfoProvider: (base: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
          const info = base();
          return info ? { ...info, priceRange: { minValue: Math.min(info.priceRange.minValue, 75), maxValue: Math.max(info.priceRange.maxValue, 120) } } : null;
        } } : {}),
      });
      line.setData(downsampleAligned(entry.points).map(point => point.value === null ? { time: point.date } : { time: point.date, value: point.value }));
      if (thresholds && index === 0) for (const value of [75,100,120]) line.createPriceLine({ price: value, color: value === 120 ? "#fb7185" : value === 75 ? "#60a5fa" : "#71717a", lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true });
    });
    chart.timeScale().fitContent();
    chart.subscribeCrosshairMove(param => onHover(dateString(param.time)));
    const observer = new ResizeObserver(() => {
      chart.applyOptions({ width: element.clientWidth, height: element.clientHeight });
      chart.timeScale().fitContent();
    });
    observer.observe(element);
    return () => { observer.disconnect(); chart.remove(); };
  }, [lines, onHover, thresholds]);
  return <div className="mt-4 border-t border-white/5 pt-3">
    <div className="flex flex-wrap items-baseline justify-between gap-1"><h3 className="text-sm font-medium text-zinc-200">{title}</h3><p className="text-xs text-zinc-500">{description}</p></div>
    <div ref={host} className="mt-2 h-[300px] w-full sm:h-[400px]" aria-label={`${title} 차트`} />
  </div>;
}

export function MarketIndicatorChart({ expectedKrxDate, liquidity }: { expectedKrxDate: string | null; liquidity: SupplementalIndicator[] }) {
  const [range, setRange] = useState<IndicatorRange>("1Y");
  const [mode, setMode] = useState<Mode>("normalized");
  const [selected, setSelected] = useState<string[]>(defaults);
  const [staticData, setStaticData] = useState<DataState>({});
  const [monthlyData, setTradeData] = useState<DataState>({});
  const [monthlyError, setTradeError] = useState(false);
  const trade = useTradePeriod();
  const preliminary = trade.active;
  const tradeData: DataState = preliminary ? trade.view?.series ?? {} : monthlyData;
  const tradeError = preliminary ? trade.error : monthlyError;
  const tradeLabel = preliminary && trade.view ? trade.item + " " + periods[trade.view.cut] + " 잠정치" : "월간";
  const definitions = useMemo(() => !preliminary ? tradeIndicators : tradeIndicators.map(item => ({
    ...item, label: trade.item + " " + item.label.replace("한국 ", ""),
    sourceUrl: item.id === "imports" ? preliminaryUrls.imports : preliminaryUrls.exports,
  })), [preliminary, trade.item]);
  const [loading, setLoading] = useState(true);
  const [hoverDate, setHoverDate] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/data/market-indicators-live/korea-trade.json", { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error(String(response.status));
        return response.json();
      })
      .then(tradeSeries)
      .then(entries => { if (!controller.signal.aborted) setTradeData(entries); })
      .catch(() => { if (!controller.signal.aborted) setTradeError(true); });
    Promise.all(staticIndicators.map(async item => {
      try {
        const [valuesResponse, metaResponse] = await Promise.all([fetch(item.dataPath, { signal: controller.signal }), fetch(item.dataPath.replace(/\.json$/, ".meta.json"), { signal: controller.signal })]);
        if (!valuesResponse.ok || !metaResponse.ok) throw new Error(`HTTP ${!valuesResponse.ok ? valuesResponse.status : metaResponse.status}`);
        const meta = await metaResponse.json() as IndicatorMetadata;
        if (!["ok", "error", "not_configured"].includes(meta.status) || typeof meta.source !== "string" || typeof meta.basis !== "string") throw new Error("출처 정보 형식 오류");
        const raw: unknown = await valuesResponse.json();
        const points = Array.isArray(raw) && raw.length === 0 ? [] : validateIndicatorPoints(raw);
        if (meta.status === "ok" && (!points.length || meta.asOf !== points.at(-1)?.date)) throw new Error("자료 기준일 불일치");
        if (item.calendar === "KRX") {
          const sourceOk = item.rawGroup === "breadth" ? meta.source === "네이버 KRX 일봉 자체 계산"
            : ["네이버 증권 · KRX 정규장 지수", "KRX 정보데이터시스템"].includes(meta.source);
          if (!sourceOk || !meta.basis.startsWith("KRX 정규장 15:30 KST")) throw new Error("KRX 15:30 기준 확인 실패");
        }
        const verified = item.calendar === "KRX" ? points.filter(p => krxCloseTime(p.date) === "15:30") : points;
        return [item.id, { points: verified, meta, ...(meta.status === "error" ? { error: meta.error ?? "수집 실패" } : {}) }] as const;
      } catch (error) {
        return [item.id, { points: [], meta: { status: "error", source: "확인 불가", basis: "확인 불가" } as IndicatorMetadata, error: error instanceof Error ? error.message : "불러오기 실패" }] as const;
      }
    })).then(entries => { if (!controller.signal.aborted) { setStaticData(Object.fromEntries(entries)); setLoading(false); } });
    return () => controller.abort();
  }, []);
  const indicators = useMemo<Indicator[]>(() => [
    ...staticIndicators.map(item => ({ ...item, group: "market" as const })),
    ...definitions.map(item => ({ ...item, group: "trade" as const })),
    ...liquidity.map(({ definition, group }) => ({ ...definition, group })),
  ], [liquidity, definitions]);
  const data = useMemo<DataState>(() => ({
    ...tradeData, ...staticData, ...Object.fromEntries(liquidity.map(item => [item.definition.id, item.data])),
  }), [liquidity, staticData, tradeData]);
  const allAvailable = useMemo(() => Object.values(data).flatMap(item => item.points.length ? [item.points] : []), [data]);
  const endDate = useMemo(() => allAvailable.map(points => points[points.length - 1].date).sort().at(-1) ?? null, [allAvailable]);
  const startDate = useMemo(() => allAvailable.map(points => points[0].date).sort()[0] ?? null, [allAvailable]);
  const dates = useMemo(() => startDate && endDate ? calendarDates(startDate, endDate) : [], [startDate, endDate]);
  const visible = useMemo(() => indicators.filter(item => selected.includes(item.id) && data[item.id]?.points.length), [indicators, selected, data]);
  const windowed = useMemo(() => Object.fromEntries(visible.map(item => {
    if (item.group === "trade") {
      const monthly = data[item.id].points.map(point => ({ ...point, sourceDate: point.date }));
      return [item.id, endDate ? selectIndicatorRange(monthly, range, endDate) : []];
    }
    const holidays = item.calendar === "KRX" ? krHolidays : item.calendar === "US" ? usHolidays : noHolidays;
    const aligned = alignIndicator(data[item.id].points, dates, holidays, item.group === "market");
    return [item.id, endDate ? selectIndicatorRange(aligned, range, endDate) : []];
  })), [visible, data, range, endDate, dates]);
  const invalidBases = useMemo(() => visible.filter(item => {
    const first = windowed[item.id]?.find(point => point.value !== null);
    return item.change === "return" && first?.value != null && first.value <= 0;
  }), [visible, windowed]);
  const chartLines = useMemo<ChartLine[]>(() => visible.flatMap(item => {
    const points = windowed[item.id] ?? [];
    const baseline = points.find(point => point.value !== null)?.value;
    if (baseline == null || (mode === "normalized" && item.change === "return" && baseline <= 0)) return [];
    const transformed = points.map(point => ({ ...point, value: point.value === null ? null : mode === "raw" ? point.value : item.change === "return" ? point.value / baseline * 100 : point.value - baseline }));
    return [{ item, points: transformed, axis: mode === "normalized" ? (item.change === "return" ? "left" as const : "right" as const) : item.axis }];
  }), [visible, windowed, mode]);
  const rawGroups = useMemo(() => [
    { id: "trade", title: "한국 수출입", description: tradeLabel + " · 억 달러" },
    { id: "balance", title: "무역수지", description: "수출 − 수입 · 억 달러" },
    { id: "index", title: "주가지수", description: "왼쪽 축 · 지수 포인트" },
    { id: "breadth", title: "등락비율 ADR", description: "오른쪽 축 · % · 점선 75 / 100 / 120" },
    { id: "rate", title: "미국 국채 금리", description: "오른쪽 축 · 수익률 %" },
    { id: "fx", title: "원/달러 환율", description: "오른쪽 축 · 원" },
    { id: "cash", title: "증시자금·주식형 펀드 잔액", description: "오른쪽 축 · 조원" },
    { id: "cash-eok", title: "미수금·반대매매", description: "오른쪽 축 · 억원" },
    { id: "forced-sale-pct", title: "미수금 대비 반대매매 비중", description: "오른쪽 축 · %" },
    { id: "turnover", title: "코스피·코스닥 거래대금", description: "오른쪽 축 · 조원" },
    { id: "fund-flow", title: "주식형 펀드 순설정액", description: "오른쪽 축 · 억원" },
    { id: "contracts", title: "코스피200 선물 포지션", description: "오른쪽 축 · 계약" },
    { id: "put-call", title: "코스피200 옵션 풋·콜 비율", description: "오른쪽 축 · 배" },
    { id: "volatility", title: "코스피200 변동성지수", description: "오른쪽 축 · 지수 포인트" },
  ].map(group => ({ ...group, lines: chartLines.filter(line => line.item.rawGroup === group.id) })).filter(group => group.lines.length), [chartLines, tradeLabel]);
  const normalized = useMemo(() => chartLines.filter(line => !nativeDifferences.some(group => group.unit === line.item.differenceUnit)), [chartLines]);
  const changeGroups = useMemo(() => nativeDifferences.map(group => ({ ...group, lines: chartLines.filter(line => line.item.differenceUnit === group.unit) })), [chartLines]);
  const selectedItems = indicators.filter(item => selected.includes(item.id));
  const hasTrade = selectedItems.some(item => item.group === "trade");
  const latestMonth = preliminary ? trade.view?.latest : tradeData.exports?.meta.asOf;
  const axisLabel = [
    normalized.some(line => line.axis === "left") && "왼쪽 축 · 시작점 100",
    normalized.some(line => line.axis === "right") && "오른쪽 축 · 시작 대비 %p",
  ].filter(Boolean).join(" / ");
  const toggle = (id: string) => {
    setHoverDate(null);
    setSelected(previous => previous.includes(id) ? previous.filter(key => key !== id) : [...previous, id]);
  };
  return <section className="mb-6 rounded-xl border border-indigo-400/25 bg-[#151a22] p-4 sm:p-5" aria-label="시장 지표 장기 비교">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-white">시장 지표 장기 비교</h2>
        <p className="mt-1 text-xs leading-5 text-zinc-400">국내 지수·ADR은 KRX 정규장 15:30 KST 기준 · 한국 수출입은 {tradeLabel} 상품 교역액</p>
      </div>
      <button type="button" className="rounded-lg border border-white/10 px-3 py-2 text-xs text-zinc-300 hover:bg-white/5"
        onClick={() => { trade.reset(); setSelected(defaults); setMode("normalized"); setRange("1Y"); setHoverDate(null); }}>기본 설정 복원</button>
    </header>
    <div className="mt-4 rounded-xl border border-white/10 bg-black/10 px-3 py-3" aria-label="표시할 지표">
      <TradePeriod state={trade} onChange={() => setHoverDate(null)} />
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 text-xs font-medium text-zinc-300">한국 수출입</span>
        {tradeIndicators.map(item => {
          const active = selected.includes(item.id);
          return <button key={item.id} type="button" onClick={() => toggle(item.id)} aria-pressed={active}
            className="rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-white/5"
            style={active ? { color: item.color, borderColor: item.color + "80", backgroundColor: item.color + "15" } : { color: "#a1a1aa", borderColor: "#3f4652" }}>
            {active ? "✓ " : "+ "}{item.label.replace("한국 ", "")}
          </button>;
        })}
        <span className="text-xs text-zinc-400 sm:ml-auto">{tradeSourceDetails(tradeData.exports?.meta.source)?.label ?? "관세청 API"} · {tradeError ? "수출입 자료 로드 실패" : latestMonth ? `${latestMonth} 기준` : "조회 중"}</span>
      </div>
      <details open className="mt-3 border-t border-white/10 pt-3">
        <summary className="cursor-pointer text-sm font-medium text-zinc-200">시장 지표 선택 <span className="ml-1 text-xs text-sky-300">{selectedItems.filter(item => item.group !== "trade").length}개 선택</span></summary>
        <div className="mt-3 space-y-3">
      {groups.map(group => <div key={group.id} role="group" aria-label={group.label} className="grid gap-1.5 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:items-baseline sm:gap-3">
        <span className="text-xs font-medium text-zinc-400">{group.label}</span>
        <div className="flex flex-wrap gap-1.5">{indicators.filter(item => item.group === group.id).map(item => {
        const active = selected.includes(item.id); const entry = data[item.id];
        const missing = entry?.meta.status === "not_configured"; const failed = Boolean(entry?.error);
        const stale = staleKrxClose(item, entry, expectedKrxDate);
        return <button key={item.id} type="button" aria-pressed={active} title={failed ? `데이터 오류: ${entry.error}` : missing ? "데이터 출처 미설정" : stale ? "최신 거래일 미반영" : item.label}
          onClick={() => toggle(item.id)}
          className="rounded-full border px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
          style={active ? { backgroundColor: item.color, borderColor: item.color, color: "#10141b" } : { backgroundColor: "#242a34", borderColor: "#3f4652", color: "#a1a1aa" }}>{item.label}{missing ? " · 미연결" : failed || stale ? " ⚠" : ""}</button>;
        })}</div>
      </div>)}
        </div>
      </details>
    </div>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
      <div className="flex w-full justify-between rounded-lg bg-black/20 p-1 sm:w-auto sm:gap-1" aria-label="차트 기간">{ranges.map(item => <button key={item} type="button" aria-pressed={range === item} onClick={() => { setRange(item); setHoverDate(null); }} className={`rounded-md px-2 py-1.5 text-xs font-medium sm:px-3 ${range === item ? "bg-sky-400/20 text-sky-200" : "text-zinc-400 hover:bg-white/5"}`}>{item}</button>)}</div>
      <div className="flex rounded-lg border border-white/10 p-1" aria-label="차트 표시 방식">{([ ["normalized","정규화"], ["raw","원시값"] ] as const).map(([value,label]) => <button key={value} type="button" aria-pressed={mode === value} onClick={() => { setMode(value); setHoverDate(null); }} className={`rounded px-3 py-1 text-xs ${mode === value ? "bg-sky-400/20 text-sky-200" : "text-zinc-400"}`}>{label}</button>)}</div>
    </div>
    <p className="mt-2 text-xs text-zinc-400">비교 기간 {chartLines.flatMap(line => line.points.find(point => point.value !== null)?.date ?? []).sort()[0] ?? "—"} ~ {endDate ?? "—"} · {mode === "normalized" ? "지표별 첫 관측값 기준" : "단위별 원시값"}</p>
    {selectedItems.some(item => staleKrxClose(item, data[item.id], expectedKrxDate)) &&
      <p className="mt-2 text-xs text-amber-300" role="status">KRX 최신 완료 거래일({expectedKrxDate}) 미반영 · 각 지표의 기준일을 확인해 주세요.</p>}
    {hasTrade && latestMonth && <p className="mt-1 text-xs leading-5 text-zinc-400">
      수출입은 {preliminary ? "누계 종료일" : "집계월 말"}에 점으로 표시합니다. 발표일과 다르며 점 사이의 선은 추세를 나타냅니다.
      {!selectedItems.some(item => item.group === "trade" && (windowed[item.id]?.length ?? 0) > 1) &&
        <span className="ml-1 text-amber-300">월간 추이를 보려면 기간을 늘려 주세요.</span>}
    </p>}
    <div className="mt-3 text-xs leading-6 text-zinc-300">
      {loading ? "데이터를 불러오는 중입니다." : selectedItems.length ? <><p className="mb-2 font-medium text-zinc-200">{hoverDate ? `${hoverDate} · 값 / 기간 시작 대비` : "최근 관측값 · 기간 시작 대비"}</p><div className="grid grid-cols-2 gap-2 md:grid-cols-4">{selectedItems.map(item => {
        const points = windowed[item.id] ?? [];
        const monthly = item.group === "trade";
        const point = hoverDate ? monthly ? points.findLast(p => p.date <= hoverDate) : points.find(p => p.date === hoverDate) : points.findLast(p => p.value !== null && p.date === p.sourceDate);
        const base = points.find(p => p.value !== null);
        const delta = point?.value != null && base?.value != null ? indicatorChange(point.value, base.value, item.change, item.differenceUnit) : "—";
        const unavailable = monthly && preliminary && trade.view && !tradeData[item.id] ? "—" : data[item.id]?.error || (monthly && tradeError) ? "자료 확인 실패" : data[item.id]?.meta.status === "not_configured" ? "출처 미설정" : "—";
        const actualDate = point?.sourceDate;
        const shortDate = (date: string) => monthly && !preliminary ? date.slice(0, 7) : date.slice(2).replaceAll("-", ".");
        return <div key={item.id} className="min-w-0 break-words rounded-lg border border-white/5 bg-white/[0.035] p-2.5 text-xs leading-5 tabular-nums" title={`${item.label} · 시작 ${base?.sourceDate ? shortDate(base.sourceDate) : "—"}${actualDate ? ` · 기준 ${shortDate(actualDate)}` : ""}`}>
          <div className="font-medium text-zinc-200"><span style={{color:item.color}}>●</span> {item.label}</div>
          <div className="mt-1 text-sm font-semibold text-white sm:text-base">{point?.value != null ? formatValue(item, point.value) : unavailable}</div>
          <div className={delta.startsWith("+") ? "text-rose-300" : delta.startsWith("-") ? "text-sky-300" : "text-zinc-400"}>{delta}</div>
          {base?.sourceDate && <span className="mr-2 text-[11px] text-zinc-400">시작 {shortDate(base.sourceDate)}</span>}
          {actualDate && <span className="text-[11px] text-zinc-400">기준 {shortDate(actualDate)}</span>}
        </div>;
      })}</div></> : "표시할 지표를 선택해 주세요."}
    </div>
    {mode === "normalized" && normalized.length > 0 && <ChartPanel title="정규화 비교" description={axisLabel} lines={normalized} onHover={setHoverDate} />}
    {mode === "normalized" && changeGroups.filter(group => group.lines.length).map(group => <ChartPanel key={group.unit} title={group.title} description={`오른쪽 축 · 기간 시작 대비 ${group.unit}`} lines={group.lines} onHover={setHoverDate} />)}
    {mode === "raw" && rawGroups.map(group => <ChartPanel key={group.id} title={group.title} description={group.description} lines={group.lines} onHover={setHoverDate} thresholds={group.id === "breadth"} />)}
    {!loading && !chartLines.length && <p className="py-10 text-center text-sm text-zinc-500">선택한 기간에 표시할 데이터가 없습니다.</p>}
    {invalidBases.length > 0 && mode === "normalized" && <p role="status" className="mt-2 text-xs text-amber-300">시작값이 0 이하인 지표는 정규화에서 제외됩니다: {invalidBases.map(item => item.label).join(", ")}</p>}
    <details className="mt-4 border-t border-white/10 pt-3">
      <summary className="cursor-pointer text-xs font-medium text-zinc-300">데이터 출처 및 계산 기준</summary>
    <div className="mt-4 space-y-1 text-xs leading-5 text-zinc-400">{selectedItems.map(item => {
      const entry = data[item.id]; if (!entry) return null;
      const stale = staleKrxClose(item, entry, expectedKrxDate);
      return <p key={item.id}><span style={{color:item.color}}>●</span> {item.label} · <a href={tradeSourceDetails(entry.meta.source)?.url ?? item.sourceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">{entry.meta.source}</a> · {entry.meta.basis}{entry.meta.asOf ? ` · ${item.group === "trade" && !preliminary ? "집계월" : "기준일"} ${entry.meta.asOf}` : ""}{entry.meta.coverageStart ? ` · 이력 ${entry.meta.coverageStart}부터` : ""}{entry.meta.fetchedAt ? ` · 수집 ${formatTime(entry.meta.fetchedAt)}` : ""}{entry.meta.status === "not_configured" ? " · 출처 미설정" : ""}{entry.error ? ` · 갱신 실패: ${entry.error}` : ""}{stale ? ` · 최신 거래일 ${expectedKrxDate} 미반영` : ""}</p>;
    })}</div>
    {selectedItems.some(item => item.rawGroup === "rate") && <p className="mt-2 text-xs leading-5 text-zinc-500">미국 재무부는 2021-12-06부터 국채 파 수익률 곡선 산출 방식을 변경했습니다.</p>}
    <p className="mt-3 text-xs leading-5 text-zinc-500">기간 시작은 지표별 구간 첫 유효 관측일입니다. 새로 추가한 자금·펀드·파생 지표는 실제 관측일에만 표시합니다. 지수·ADR·금리·환율의 주말과 확인된 휴장일에는 원본 날짜를 함께 표시합니다. ADR 이력은 현재 구성종목으로 과거를 재구성합니다. 미국 지표와 원/달러는 각 원본의 기준 시각을 따릅니다.</p>
    </details>
  </section>;
}
