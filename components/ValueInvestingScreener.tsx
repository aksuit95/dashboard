"use client";

import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { minerviniUniverseIds, minerviniUniverses } from "@/config/minervini";
import { valueSectors } from "@/config/value-investing";
import { formatNumber } from "@/lib/format";
import {
  compareScreenRows, filterScreenRows, minimumCashConversion, minimumRetentionTest, passesValueScreen, screenMetrics,
  selectionStrength, valueHref, type ScreenMetric, type ScreenOptions, type ScreenRow,
} from "@/lib/value-investing/screen";
import { dartReportUrl, type Rate, type ValueBoard } from "@/lib/value-investing/model";

const panel = "rounded-xl border border-white/10 bg-[#111722]";
const input = "h-8 min-w-0 rounded-md border border-white/15 bg-slate-950/80 px-2 text-xs text-slate-100";
const compactLabels: Partial<Record<ScreenMetric, string>> = {
  retentionTest: "유보이익", interestDividendAdjusted: "조정 영업CF", ownerEarnings: "오너 이익",
  cashRatio: "현금 비중", evMultiple: "EV / 영업CF",
};
type SortKey = ScreenMetric | "name";
type Metric = (typeof screenMetrics)[number];

function showNumber(value: number | null, unit: Metric["unit"]) {
  if (value == null) return "—";
  if (unit === "won") return formatNumber(value, 0) + "원";
  if (unit === "eok") return formatNumber(value / 1e8, 1);
  return formatNumber(value, 2) + (unit === "pct" ? "%" : "배");
}

function SelectionCommentary({ row, peers, ratePercent }: { row: ScreenRow; peers: readonly ScreenRow[]; ratePercent: number }) {
  const strength = selectionStrength(row, peers, ratePercent);
  if (!strength) return null;
  const { key, value } = strength;
  const evidence = row.strengthEvidence?.[key];
  const labels = {
    fcfYield: "FCF 수익률", cashConversion: "현금전환율", retentionTest: "유보이익 테스트", incrementalRoe: "증분 ROE",
  };
  return <>
    <strong className="font-semibold text-slate-100">{labels[key]} {showNumber(value, key === "retentionTest" ? "multiple" : "pct")}</strong>{" "}
    {evidence?.text ?? "세부 공시 근거 미확인"}
    {evidence?.filings.map(({ receipt, end }) => <a key={receipt} href={dartReportUrl(receipt)} target="_blank" rel="noreferrer"
      className="ml-1.5 whitespace-nowrap text-cyan-300 underline decoration-cyan-300/30"
      aria-label={`${row.name} ${end} DART 원문`}>{end.slice(2, 7).replace("-", ".")} 공시</a>)}
  </>;
}

function Choice({ label, active, options }: { label: string; active: boolean; options: ScreenOptions }) {
  return <Link href={valueHref(options)} scroll={false} aria-current={active ? "true" : undefined}
    className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs ${active ? "bg-cyan-300/15 font-semibold text-cyan-100" : "text-zinc-400 hover:text-slate-100"}`}>{label}</Link>;
}

export function ValueUniverseNav({ options }: { options: ScreenOptions }) {
  return <nav aria-label="비교 종목군" className="flex w-fit rounded-lg border border-white/10 p-0.5">
    <Choice label="담당 업종" active={!options.universe} options={{ ...options, universe: undefined, sector: options.universe ? "" : options.sector }} />
    {minerviniUniverseIds.map(universe => <Choice key={universe} label={minerviniUniverses[universe].name} active={options.universe === universe}
      options={{ ...options, universe, sector: options.universe === universe ? options.sector : "" }} />)}
  </nav>;
}

export function ValueInvestingScreener({ rows, options, reportDate, freshness, rate, membership }: {
  rows: ScreenRow[]; options: ScreenOptions; reportDate: string | null; freshness: ReactNode; rate: Rate | null;
  membership?: ValueBoard["membership"];
}) {
  const sectors: readonly string[] = options.universe ? [...new Set(rows.map(row => row.sector))].sort((a, b) => a.localeCompare(b, "ko")) : valueSectors;
  const [sector, setSector] = useState(sectors.includes(options.sector) ? options.sector : "");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: "fcfYield", descending: true });
  const selected = { ...options, sector };
  const selectedOnly = options.view === "selected";
  const ratePercent = rate?.percent ?? null;

  const selectionPool = useMemo(() => selectedOnly ? rows.filter(row => passesValueScreen(row, ratePercent)) : rows,
    [rows, selectedOnly, ratePercent]);
  const visible = useMemo(() => filterScreenRows(selectionPool, sector, search)
    .sort((a, b) => compareScreenRows(a, b, sort.key, sort.descending)), [selectionPool, sector, search, sort]);

  function heading(key: SortKey, label: string, fullLabel?: string) {
    const active = sort.key === key;
    return <th key={key} role="columnheader" scope="col" aria-sort={active ? sort.descending ? "descending" : "ascending" : undefined}
      className={`px-1.5 py-2 align-bottom ${key === "name" ? "w-[16%] text-left" : "text-right"}`}>
      <button type="button" title={fullLabel} className={`font-medium leading-tight break-keep hover:text-cyan-200 ${active ? "text-cyan-200" : "text-zinc-300"}`}
        onClick={() => setSort(previous => ({ key, descending: previous.key === key ? !previous.descending : key !== "name" }))}>
        {label} {active && <span aria-hidden>{sort.descending ? "↓" : "↑"}</span>}
      </button>
    </th>;
  }

  return <section aria-labelledby="value-screen-title" className="@container space-y-2.5">
    <header className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h1 id="value-screen-title" className="text-xl font-semibold tracking-tight">가치투자 스크리너</h1>
          <p className="text-xs tabular-nums text-zinc-400" aria-live="polite">{visible.length}종목</p>
        </div>
        <p className="text-xs leading-snug text-zinc-400">
          재무 기준 {reportDate ?? "미확인"}
          {rate && <> · 국고채 10년 {formatNumber(rate.percent, 2)}%</>}
          {membership && <> · <span title={membership.source === "KRX" ? "한국거래소 지수구성종목" : "한국거래소 보관 목록과 현재 공개 목록 일치"}>구성 {membership.date}</span></>}
        </p>
      </div>
      {freshness}
      <div className={`${panel} flex flex-wrap items-center gap-1.5 px-2 py-2`}>
        <ValueUniverseNav options={selected} />
        <nav aria-label="종목 보기" className="flex rounded-lg border border-white/10 p-0.5">
          <Choice label="전체 종목" active={!selectedOnly} options={{ ...selected, view: undefined }} />
          <Choice label="선별 종목" active={selectedOnly} options={{ ...selected, basis: "ttm", view: "selected" }} />
        </nav>
        <nav aria-label="재무제표 범위" className="flex rounded-lg border border-white/10 p-0.5">
          <Choice label="연결" active={options.scope === "CFS"} options={{ ...selected, scope: "CFS" }} />
          <Choice label="별도" active={options.scope === "OFS"} options={{ ...selected, scope: "OFS" }} />
        </nav>
        {!selectedOnly && <nav aria-label="지표 기간" className="flex rounded-lg border border-white/10 p-0.5">
          <Choice label="TTM" active={options.basis === "ttm"} options={{ ...selected, basis: "ttm" }} />
          <Choice label="연간" active={options.basis === "annual"} options={{ ...selected, basis: "annual" }} />
        </nav>}
        <select className={`${input} max-w-36`} aria-label="업종" value={sector} onChange={event => setSector(event.target.value)}>
          <option value="">전체 업종</option>
          {sectors.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
        <input type="search" className={`${input} w-28 flex-1 sm:max-w-44`} aria-label="종목명 또는 종목코드" placeholder="종목명·코드" value={search} onChange={event => setSearch(event.target.value)} />
        <div className="flex min-w-0 items-center gap-1 @min-[46rem]:hidden">
          <select className={`${input} max-w-32`} aria-label="정렬 지표" value={sort.key} onChange={event => {
            const key = event.target.value as SortKey;
            setSort({ key, descending: key !== "name" });
          }}>
            <option value="name">종목명</option>
            {screenMetrics.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
          </select>
          <button type="button" className={input} aria-label={sort.descending ? "내림차순 · 오름차순으로 변경" : "오름차순 · 내림차순으로 변경"}
            onClick={() => setSort(previous => ({ ...previous, descending: !previous.descending }))}>{sort.descending ? "↓" : "↑"}</button>
        </div>
      </div>
      {selectedOnly && <p className="px-1 text-xs leading-snug text-zinc-400">
        <strong className="font-semibold text-zinc-200">TTM 6개 조건</strong> · FCF와 이자·배당 제외 영업CF &gt; 0 · FCF 수익률과 증분 ROE ≥ 국고채 10년{rate && ` (${formatNumber(rate.percent, 2)}%)`} · 현금전환율 ≥ {minimumCashConversion}% · 유보이익 ≥ {minimumRetentionTest.toFixed(1)}배
      </p>}
    </header>
    <div className={panel}>
      <table role="table" className="block w-full table-fixed text-xs tabular-nums @min-[46rem]:table" aria-label={selectedOnly ? "가치투자 선별 종목" : "업종별 가치투자 비교표"}>
        <thead role="rowgroup" className="sticky top-0 z-10 hidden border-b border-white/10 bg-[#111722] @min-[46rem]:table-header-group">
          <tr role="row">{heading("name", "종목")}{selectedOnly && <th scope="col" role="columnheader"
            className="w-[25%] px-2 py-2 text-left align-bottom font-medium text-zinc-300">선정 이유</th>}
            {screenMetrics.map(({ key, label, unit }) => heading(key,
            (compactLabels[key] ?? label) + (unit === "eok" ? " (억)" : ""), label))}</tr>
        </thead>
        <tbody role="rowgroup" className="block divide-y divide-white/5 @min-[46rem]:table-row-group">
          {visible.map(row => <tr key={row.code} role="row"
            className={`grid grid-cols-5 px-1 hover:bg-white/[.035] @min-[46rem]:table-row ${selectedOnly
              ? "grid-rows-[2rem_auto_2.625rem_2.625rem]" : "h-[116px] grid-rows-[2rem_2.625rem_2.625rem] @min-[46rem]:h-11"}`}>
            <th scope="row" role="rowheader" className="col-span-5 flex min-w-0 items-center gap-2 px-1.5 text-left @min-[46rem]:table-cell">
              <Link href={valueHref(selected, row.code)} title={row.name} className="block truncate font-semibold leading-4 text-cyan-200 hover:underline">{row.name}</Link>
              <span title={[row.code, row.sector, row.reportDate, ...row.issues].filter(Boolean).join(" · ")}
                className="block truncate text-[10px] font-normal leading-3 text-zinc-400">
                {row.reportDate && row.reportDate !== reportDate && `${row.reportDate} · `}
                {row.issues.length ? row.issues.join(" · ") : `${row.code} · ${row.sector}`}
              </span>
            </th>
            {selectedOnly && ratePercent != null && <td role="cell" className="col-span-5 px-1.5 pb-2 text-left text-[11px] leading-relaxed text-slate-300 @min-[46rem]:table-cell @min-[46rem]:px-2 @min-[46rem]:py-2">
              <span className="mr-1.5 font-medium text-slate-100 @min-[46rem]:sr-only">선정 이유</span>
              <SelectionCommentary row={row} peers={selectionPool} ratePercent={ratePercent} />
            </td>}
            {screenMetrics.map(({ key, label, unit }) => <td key={key} role="cell"
              className={`flex min-w-0 flex-col justify-end gap-0.5 px-0.5 pb-1.5 leading-tight @min-[46rem]:table-cell @min-[46rem]:break-all @min-[46rem]:px-1.5 @min-[46rem]:pb-0 @min-[46rem]:text-right ${(row.metrics[key] ?? 0) < 0 ? "text-rose-300" : row.metrics[key] == null ? "text-zinc-500" : "text-slate-100"}`}>
              <span className="text-[10px] leading-[1.05] text-zinc-400 @min-[46rem]:hidden" title={label}>
                {compactLabels[key] ?? label}{unit === "eok" && " (억)"}
              </span>
              <span title={key === "cashRatio" && row.cashRatioIsMinimum ? "공시로 확인한 현금과 금융상품으로 계산한 최소 비중"
                : key === "evMultiple" && (row.evMultipleMaximum != null || row.evDebtStatus) ?
                  [row.excludedMetrics?.evMultiple, row.evDebtStatus, row.evMultipleMaximum != null && "EV 배수 상한"].filter(Boolean).join(" · ")
                : row.metrics[key] == null ? (key !== "close" ? row.valuationExcluded ?? row.excludedMetrics?.[key] : undefined) ?? "자료 미확인" : undefined}
                className="whitespace-nowrap text-[11px] @min-[46rem]:whitespace-normal @min-[46rem]:text-xs">
                {key === "cashRatio" && row.cashRatioIsMinimum && "≥"}
                {key === "evMultiple" && row.evMultipleMaximum != null ? `≤${showNumber(row.evMultipleMaximum, unit)}`
                  : row.metrics[key] == null && key !== "close" && (row.valuationExcluded || row.excludedMetrics?.[key]) ? "제외" : showNumber(row.metrics[key], unit)}
              </span>
            </td>)}
          </tr>)}
          {!visible.length && <tr role="row" className="block @min-[46rem]:table-row"><td role="cell" colSpan={screenMetrics.length + (selectedOnly ? 2 : 1)} className="block px-3 py-5 text-center text-xs text-zinc-400 @min-[46rem]:table-cell">
            {selectedOnly && !rate ? "같은 거래일의 국고채 10년 수익률이 없어 선별할 수 없습니다."
              : selectedOnly && !sector && !search.trim() ? "6개 조건을 모두 충족한 종목이 없습니다."
              : "조건에 맞는 종목이 없습니다."}
          </td></tr>}
        </tbody>
      </table>
    </div>
    <p className="px-1 text-xs text-zinc-400">— 자료 미확인 · 제외 산식 적용 대상 아님{visible.some(row => row.cashRatioIsMinimum) && " · ≥ 현금·금융자산 비중 하한"}
      {visible.some(row => row.evMultipleMaximum != null) && " · ≤ EV 배수 상한"}</p>
  </section>;
}
