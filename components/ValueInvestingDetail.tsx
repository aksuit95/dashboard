import Link from "next/link";
import { formatNumber, formatSigned, formatWhen } from "@/lib/format";
import type { analyzeValue } from "@/lib/value-investing/analyze";
import { dartReportUrl, type ValueCompany, type ValuePublication } from "@/lib/value-investing/model";
import { valueHref, type ScreenOptions } from "@/lib/value-investing/screen";
import { ValueDetailPages, ValueDetailPanels } from "./ValueDetailPanels";

type Analysis = NonNullable<ReturnType<typeof analyzeValue>>;
type Amount = number | null;
const panel = "min-w-0 rounded-xl border border-white/10 bg-[#111722] p-2.5 sm:p-3";
const table = "w-full text-right text-[11px] leading-tight tabular-nums sm:text-xs [&_th]:px-1 [&_th]:py-1 [&_td]:px-1 [&_td]:py-1 sm:[&_th]:px-1.5 sm:[&_td]:px-1.5";
const money = (value: Amount, digits = 1) => value == null ? "—" : formatNumber(value / 1e8, digits);
const unit = (value: Amount, suffix: string, digits = 2) => value == null ? "산출 불가" : `${formatNumber(value, digits)}${suffix}`;
const won = (value: Amount) => value == null ? "—" : formatNumber(value, 0);
const stockMoney = (value: Amount) => value == null ? "산출 불가" : `${money(value)}억 원`;
const tone = (value: Amount) => value != null && value < 0 ? "text-rose-300" : "";
const chunks = <T,>(rows: T[], size: number) => Array.from({ length: Math.ceil(rows.length / size) },
  (_, index) => rows.slice(index * size, (index + 1) * size));

function quarterSignMessage(q: Analysis["selectedQuarter"]) {
  if (!q.signsDiffer || q.cfo == null || q.profit == null) return null;
  return `${q.year}년 ${q.quarter}분기 단독 · 순이익 ${formatSigned(q.profit / 1e8)}억 원 · 영업현금흐름 ${formatSigned(q.cfo / 1e8)}억 원`;
}

function ReportLink({ receipt, children }: { receipt: string; children?: React.ReactNode }) {
  return <a href={dartReportUrl(receipt)} target="_blank" rel="noreferrer" className="font-medium text-cyan-300 underline decoration-cyan-300/30 underline-offset-4">{children ?? receipt}</a>;
}

function Choice({ selected, link, label }: { selected: boolean; link: string; label: string }) {
  return <Link href={link} aria-current={selected ? "true" : undefined}
    className={`rounded-md px-2 py-1 text-xs sm:px-3 sm:py-1.5 sm:text-sm ${selected ? "bg-cyan-300/15 font-medium text-cyan-200" : "text-zinc-400 hover:bg-white/5 hover:text-white"}`}>{label}</Link>;
}

function Stat({ label, value, detail, negative = false }: { label: string; value: string; detail: string; negative?: boolean }) {
  return <div className="min-w-0 rounded-xl border border-white/10 bg-[#111722] px-2.5 py-1.5 sm:p-3">
    <dt className="text-xs font-medium text-zinc-300">{label}</dt>
    <dd className={`mt-0.5 text-sm font-semibold tracking-tight tabular-nums sm:text-xl ${negative ? "text-rose-300" : "text-slate-100"}`}>{value}</dd>
    <dd className="sr-only mt-0.5 text-[11px] leading-snug text-zinc-400 sm:not-sr-only">{detail}</dd>
  </div>;
}

function Lines({ rows }: { rows: [string, Amount][] }) {
  return <dl className="divide-y divide-white/5 text-xs">
    {rows.map(([label, value], index) => <div key={`${label}-${index}`} className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-zinc-400">{label}</dt><dd className={`whitespace-nowrap tabular-nums ${tone(value)}`}>{money(value, 2)}</dd>
    </div>)}
  </dl>;
}

function CashWalk({ a }: { a: Analysis }) {
  const q = a.selectedQuarter;
  const signMessage = quarterSignMessage(q);
  const { flows, openingCash, closingCash, heldForSaleCash } = a.report.current;
  const movements = [flows.cfo, flows.investing, flows.financing, flows.fx, heldForSaleCash ?? 0];
  const change = closingCash != null && openingCash != null ? closingCash - openingCash : null;
  const residual = change != null && movements.every((value): value is number => value != null)
    ? change - movements.reduce((sum, value) => sum + value, 0) : null;
  const entries: [string, Amount, Amount][] = [
    ["기초 현금", q.opening, openingCash], ["영업활동", q.cfo, flows.cfo], ["투자활동", q.investing, flows.investing],
    ["재무활동", q.financing, flows.financing], ["환율 변동", q.fx, flows.fx],
  ];
  if (q.heldForSaleCash != null || heldForSaleCash != null) entries.push(["매각예정자산으로 분류된 현금", q.heldForSaleCash, heldForSaleCash ?? null]);
  entries.push(["기말 현금", q.closing, closingCash], ["현금 증감", q.cashChange, change], ["대사 차이", q.residual, residual]);
  return <section className={panel} aria-labelledby="value-cash-walk">
    <h3 id="value-cash-walk" className="font-semibold">현금 증감 대사</h3>
    {signMessage
      ? <p className="mb-2 mt-1 text-xs leading-relaxed text-zinc-300">{signMessage}</p>
      : <p className="mb-2 mt-1 text-xs text-zinc-400">{q.year}년 {q.quarter}분기 · 억 원</p>}
    <ValueDetailPages label="현금 증감 대사 페이지" pages={chunks(entries, 5).map((rows, index) =>
      <table key={index} className={table}>
        <thead className="border-b border-white/10 text-zinc-400"><tr><th scope="col" className="text-left">항목</th><th scope="col">분기 단독</th><th scope="col">연초 누적</th></tr></thead>
        <tbody className="divide-y divide-white/5">
          {rows.map(([label, quarter, ytd]) => <tr key={label}><th scope="row" className="text-left font-medium text-zinc-400">{label}</th>
            <td className={tone(quarter)}>{money(quarter, 2)}</td><td className={tone(ytd)}>{money(ytd, 2)}</td>
          </tr>)}
        </tbody>
      </table>)} />
  </section>;
}

function Trend({ items }: { items: Analysis["trend"] }) {
  const max = Math.max(1, ...items.flatMap(item => [Math.abs(item.cfo ?? 0), Math.abs(item.fcf ?? 0)]));
  const metricGroups = [
    [["순이익", "profit"], ["영업CF", "cfo"], ["FCF", "fcf"]],
    [["CAPEX", "capex"], ["조정 영업CF", "adjustedCfo"], ["기말 현금", "closing"]],
  ] as const;
  return <section className={panel} aria-labelledby="value-trend">
    <header className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
      <h3 id="value-trend" className="font-semibold">최근 8분기 현금흐름</h3>
      <p className="text-xs text-zinc-400">분기 단독값 · 억 원</p>
    </header>
    <div>
      <div className="flex justify-end gap-4 text-[11px] leading-tight sm:mb-1 sm:text-xs" aria-hidden="true">
        <span className="text-cyan-300">● 영업CF</span><span className="text-emerald-300">● FCF</span>
      </div>
      <div className="relative mb-1 grid grid-cols-8 gap-1" aria-hidden="true">
        <div className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-white/15" />
        {items.map(item => <div key={item.end} className="relative flex h-8 items-center justify-center gap-0.5 border-r border-white/5 last:border-0 sm:h-20">
          {([item.cfo, item.fcf] as const).map((value, index) =>
            <div key={index} className="relative h-full w-1.5 sm:w-3">
              {value != null && <div className={`absolute inset-x-0 rounded-sm ${index ? "bg-emerald-400" : "bg-cyan-400"} ${value < 0 ? "opacity-65" : ""}`}
                style={{ height: `${Math.max(1, Math.abs(value) / max * 47)}%`, [value < 0 ? "top" : "bottom"]: "50%" }} />}
            </div>)}
        </div>)}
      </div>
      <div className="mb-2 grid grid-cols-8 gap-1 text-center text-[10px] tabular-nums text-zinc-400" aria-hidden="true">
        {items.map(q => <span key={q.end}>{String(q.year).slice(2)} Q{q.quarter}</span>)}
      </div>
      <ValueDetailPages label="분기 추이 페이지" pages={chunks(items, 4).reverse().flatMap(quarters =>
        metricGroups.map((labels, group) => <table key={`${quarters[0].end}-${group}`} className={table}>
          <thead className="border-b border-white/10 text-zinc-400"><tr><th scope="col" className="text-left">분기</th>
            {labels.map(([label]) => <th key={label} scope="col">{label}</th>)}
            <th scope="col">공시</th>
          </tr></thead>
          <tbody className="divide-y divide-white/5">
            {quarters.map(q => {
              const signMessage = quarterSignMessage(q);
              return <tr key={q.end}><th scope="row" className="whitespace-nowrap text-left font-medium text-zinc-400">{String(q.year).slice(2)} Q{q.quarter}</th>
                {labels.map(([label, key]) => <td key={label} className={tone(q[key])}>{money(q[key])}</td>)}
                <td>{q.report && <ReportLink receipt={q.report.receipt}>{q.comparison ? "비교" : "원문"}</ReportLink>}
                  {signMessage && <span className="ml-1 text-[10px] text-zinc-400" aria-label={signMessage} title={signMessage}>부호 차이</span>}
                </td>
              </tr>;
            })}
          </tbody>
        </table>))} />
    </div>
  </section>;
}

export function ValueInvestingDetail({ company, data, analysis: a, options, marketDate }: {
  company: ValueCompany; data: ValuePublication; analysis: Analysis; options: ScreenOptions; marketDate: string | null;
}) {
  const { scope, basis } = options;
  const q = a.selectedQuarter;
  const fcfNote = a.capexMismatch ? "연간·분기 누적 취득액 비교 불가" :
    a.fcf == null && a.cfo != null ? `유형·무형자산 현금취득액 일부 결측 · 영업CF 상한 ${stockMoney(a.cfo)}` : "영업CF에서 유형·무형자산 취득 차감";
  const payoutPeriod = a.startQuote && a.endQuote ? `${a.startQuote.date} ~ ${a.endQuote.date}` : "비교 기준일 시총 결측";
  const retentionNote = a.amountRetained == null ? "지배주주 순이익 또는 현금배당 확인 필요"
    : a.amountRetained <= 0 ? "유보이익이 0 이하라 산출 불가"
    : a.shareholderReturn == null ? "배당·자기주식 매입의 실제 현금지급액 확인 필요"
    : `1년 시총 변동·환원 ÷ 유보이익 · ${payoutPeriod}`;
  return <div className="space-y-2.5">
    <section className={`${panel} flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5`} aria-label="종목 분석 기준">
      <div>
        <h1 className="text-lg font-semibold sm:text-xl">{company.name} <span className="ml-1 text-[11px] font-normal text-zinc-400">{company.code} · {company.market} · {company.sector}</span></h1>
        <p className="mt-1 text-xs text-zinc-400">재무 기준 {a.report.end} · <ReportLink receipt={a.report.receipt}>{a.report.filedAt} 공시</ReportLink></p>
        <p className="mt-1 text-[11px] leading-snug text-zinc-400 sm:text-xs">KRX 정규장 15:30 KST · {marketDate ?? "거래일 확인 필요"} · {a.market
          ? <>종가 <strong className="text-slate-100">{won(a.market.close)}원</strong> · 시총 {money(a.market.marketCap)}억 원</>
          : <>종가 결측{data.market && <> · 마지막 수집 기준일 {data.market.date}</>}</>}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <nav aria-label="재무제표 범위" className="flex rounded-lg border border-white/10 p-1">
          <Choice selected={scope === "CFS"} link={valueHref({ ...options, scope: "CFS" }, company.code)} label="연결" />
          <Choice selected={scope === "OFS"} link={valueHref({ ...options, scope: "OFS" }, company.code)} label="별도" />
        </nav>
        <nav aria-label="지표 기간" className="flex rounded-lg border border-white/10 p-1">
          <Choice selected={basis === "ttm"} link={valueHref({ ...options, basis: "ttm" }, company.code)} label="TTM" />
          <Choice selected={basis === "annual"} link={valueHref({ ...options, basis: "annual" }, company.code)} label="연간" />
        </nav>
      </div>
    </section>

    <ValueDetailPanels key={`${company.code}:${scope}:${basis}`} panels={[
    { label: "요약", content: <dl className="grid grid-cols-2 gap-1.5 sm:gap-2 xl:grid-cols-4">
      <Stat label="잉여현금흐름 · FCF" value={stockMoney(a.fcf)} detail={fcfNote} negative={(a.fcf ?? 0) < 0} />
      <Stat label="FCF 수익률" value={unit(a.fcfYield, "%")} detail={a.rate ? `${a.rate.date} 국고채 10년 ${unit(a.rate.percent, "%")}` : "FCF ÷ 시총 · 국고채 10년 결측"} />
      <Stat label="현금전환율" value={unit(a.cashConversion, "%")} detail="영업CF ÷ 순이익 · 순이익 양수일 때 계산" />
      <Stat label="이자·배당 제외 영업CF" value={stockMoney(a.interestDividendAdjusted)} detail="영업활동으로 공시한 이자·배당 수취액 차감" negative={(a.interestDividendAdjusted ?? 0) < 0} />
      <Stat label="오너 이익 추정" value={stockMoney(a.ownerEarnings)} detail={a.ownerEarnings != null ? "유지 CAPEX 대용으로 해당 12개월의 총 CAPEX 사용"
        : a.capex == null ? fcfNote : "같은 기간의 비현금 조정 또는 운전자본 변동을 공시에서 확인하지 못함"} negative={(a.ownerEarnings ?? 0) < 0} />
      <Stat label="유보이익 1달러 테스트" value={unit(a.retentionTest, "배")} detail={retentionNote} negative={(a.retentionTest ?? 0) < 0} />
      <Stat label="증분 ROE" value={unit(a.incrementalRoe, "%")} detail={a.previousProfit == null ? "직전 동등 기간 지배주주 이익 결측" : "지배주주 이익 증가분 ÷ 누적 유보이익"} negative={(a.incrementalRoe ?? 0) < 0} />
      <Stat label="현금·금융자산 비중 / EV·영업CF" value={`${a.cashRatioIsMinimum ? "≥" : ""}${unit(a.cashRatio, "%")} / ${a.evMultipleMaximum == null ? "" : "≤"}${unit(a.evMultipleMaximum ?? a.evMultiple, "배")}`}
        detail={a.debt == null && a.evMultipleMaximum != null ? "공시의 재무활동 부채 합계로 EV 배수 상한 계산"
          : a.cashProducts == null && a.cashProductsMinimum != null
          ? `공시로 확인한 현금·금융상품 ${stockMoney(a.cashProductsMinimum)} · 비중 하한${a.evMultipleMaximum == null ? "" : " · EV 배수 상한"}`
          : `현금·상각후원가 금융자산 ${stockMoney(a.cashProducts)} · 리스 포함`} />
    </dl> },

    { label: "분기 추이", content: <Trend items={a.trend} /> },
    { label: "현금 대사", content: <CashWalk a={a} /> },
    { label: "현금 구성", content: <section className={panel} aria-labelledby="value-cash-components">
        <h3 id="value-cash-components" className="font-semibold">현금흐름 구성</h3>
        <p className="mb-2 mt-1 text-xs text-zinc-400">{q.year}년 {q.quarter}분기 단독 · 억 원</p>
        <ValueDetailPages label="현금흐름 구성 페이지" pages={chunks<[string, Amount]>([["영업이익", q.operatingProfit], ["세전 영업외손익", q.nonOperating], ["순이익", q.profit], ["이자 수취", q.interestReceived],
          ["배당 수취", q.dividendReceived], ["상각후원가 금융자산 처분·만기", q.financialDisposals], ["상각후원가 금융자산 취득", q.financialPurchases],
          ["유형 / 무형자산 취득 합계", q.capex], ["사업결합 현금 증감", q.acquisitions], ["자기주식 취득", q.buybacks], ["리스부채 상환", q.leasePaid]], 6)
          .map((rows, index) => <Lines key={index} rows={rows} />)} />
      </section> },
    ...(q.report?.current.adjustments ? [{ label: "공시 주석", content: <section className={panel}>
      <h3 className="mb-2 text-sm font-semibold">순이익과 영업창출현금 조정 · 누적 · 억 원</h3>
      <ValueDetailPages label="공시 주석 페이지" pages={chunks(q.report.current.adjustments.rows, 5).map((rows, index) =>
        <Lines key={index} rows={rows.map(row => [row.label, row.won])} />)} />
    </section> }] : []),

    { label: "계산 근거", content: <section className={panel}>
      <h3 className="mb-2 text-sm font-semibold">계산 근거 및 DART 원문</h3>
      <ValueDetailPages label="계산 근거 페이지" pages={[
        <div key="operations">
          <p className="mb-2 text-xs leading-relaxed text-zinc-400">현금흐름 산출 · 억 원 · {fcfNote}</p>
          <Lines rows={[["기간 영업CF", a.cfo], ["기간 순이익", a.profit], ["기간 CAPEX", a.capex], ["감가상각·상각", a.depreciation], ["기타 비현금·비영업 조정", a.other],
            ["운전자본 변동", a.workingCapital]]} />
        </div>,
        <div key="retained">
          <p className="mb-2 text-xs leading-relaxed text-zinc-400">유보이익은 지배주주 이익에서 현금배당을 뺀 금액이며, 환원에는 현금배당과 자기주식 취득이 포함됩니다. · 억 원</p>
          <Lines rows={[["누적 유보이익", a.amountRetained], ["1년 주주환원", a.shareholderReturn], ["1년 시총 변동", a.marketCapChange],
            ["직전 동등 기간 지배주주 이익", a.previousProfit]]} />
        </div>,
        <div key="assets">
          <p className="mb-2 text-xs leading-snug text-zinc-400">금융자산은 상각후원가 기준이며, 참고 EV에는 리스를 포함합니다. · 억 원</p>
          <Lines rows={[["현금및현금성자산", a.report.cash], ["단기 금융자산", a.report.shortProducts], ["장기 금융자산", a.report.longProducts],
            ["차입금·사채", a.report.loansAndBonds], ["리스부채", a.report.leases], ["EV", a.ev]]} />
        </div>,
        <div key="source">
          {a.market && <p className="text-xs text-zinc-400">상장주식수 {won(a.market.shares)}주 · 시세 수집 {formatWhen(a.market.fetchedAt)} KST</p>}
          <ul className="mt-2 space-y-1 text-xs text-zinc-400">
            {a.inputs.map(({ report, comparative, sign }) => <li key={`${report.receipt}-${sign}`}>
              {sign > 0 ? "+" : "−"} {report.end} {comparative ? "전년 동기 비교 열" : "당기 열"} · <ReportLink receipt={report.receipt} />
            </li>)}
          </ul>
        </div>,
      ]} />
    </section> },
    ...(a.report.audit.length > 0 ? [{ label: "원문 대조", content: <section className={panel}>
        <p className="mb-2 text-xs text-zinc-400">선택 공시의 API 계정과 원문 당기 금액 · 원 단위. 지출 계정은 원문의 부호를 표시합니다.</p>
        <ValueDetailPages label="원문 대조 페이지" pages={chunks(a.report.audit, 5).map((rows, index) =>
        <table key={index} className={table}>
          <thead className="border-b border-white/10 text-zinc-400"><tr><th scope="col" className="text-left">계정</th><th scope="col">OpenDART API</th><th scope="col">공시 원문</th></tr></thead>
          <tbody className="divide-y divide-white/5">
            {rows.map(row => <tr key={`${row.statement}:${row.label}`}><th scope="row" className="text-left font-medium">{row.label}</th><td>{won(row.api)}</td><td>{won(row.original)}</td></tr>)}
          </tbody>
        </table>)} />
    </section> }] : []),
    ...(a.warnings.length > 0 || data.warnings.length > 0 ? [{ label: "공시 확인", content:
      <ul className={`${panel} space-y-1 text-xs text-zinc-300`}>
        {[...new Set([...a.warnings, ...data.warnings])].map(warning => <li key={warning}>{warning}</li>)}
      </ul> }] : []),
    ]} />
  </div>;
}
