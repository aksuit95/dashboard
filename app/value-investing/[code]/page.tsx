import Link from "next/link";
import { notFound } from "next/navigation";
import { minerviniUniverses } from "@/config/minervini";
import { ValueInvestingDetail } from "@/components/ValueInvestingDetail";
import { formatNumber } from "@/lib/format";
import { analyzeValue } from "@/lib/value-investing/analyze";
import { readValueScreenBoard } from "@/lib/value-investing/board";
import { shiftUp } from "@/lib/value-investing/model";
import { screenOptions, valueHref, type ScreenParams } from "@/lib/value-investing/screen";
import { readValuePublication, valueMarketDate } from "@/lib/value-investing/source";

export const dynamic = "force-dynamic";

export default async function ValueDetailPage({ params, searchParams }: {
  params: Promise<{ code: string }>;
  searchParams: Promise<ScreenParams>;
}) {
  const [{ code }, query] = await Promise.all([params, searchParams]);
  if (!/^[0-9A-Z]{6}$/.test(code)) notFound();
  const options = screenOptions(query);
  const latestDate = (() => { try { return valueMarketDate(); } catch { return null; } })();
  const { board, marketDate } = await readValueScreenBoard(options.universe, latestDate, options.view === "selected");
  let stock = board?.stocks.find(item => item.company.code === code);
  if (!stock && !options.universe && code === shiftUp.code) {
    const data = await readValuePublication().catch(() => null);
    if (data) stock = { company: { code: shiftUp.code, name: shiftUp.name, listedOn: shiftUp.listedOn, market: "KOSPI", sector: "게임" }, data };
  }
  if (!stock) notFound();
  const { company, data } = stock;
  if (company.valuationExcluded) {
    const close = data.market?.date === marketDate ? `${formatNumber(data.market.close, 0)}원` : "결측";
    return <div>
      <Link href={valueHref(options)} className="mb-2 inline-block text-sm text-cyan-300 hover:underline">
        ← {options.universe ? minerviniUniverses[options.universe].name : "가치투자"} 스크리너
      </Link>
      <section className="rounded-xl border border-white/10 bg-[#111722] p-4">
        <h1 className="text-xl font-semibold">{company.name} <span className="text-xs font-normal text-zinc-400">{code} · {company.sector}</span></h1>
        <p className="mt-2 text-sm text-zinc-400">KRX 15:30 KST · {marketDate ?? "기준일 미확인"} · 종가 {close}</p>
        <p className="mt-2 text-sm text-zinc-400">{company.valuationExcluded}의 현금흐름은 일반 사업회사와 비교 기준이 달라 가치투자 지표 산출에서 제외했습니다.</p>
      </section>
    </div>;
  }
  const analysis = analyzeValue(data, options.scope, options.basis, marketDate ?? "");
  const alternate = options.scope === "CFS" ? "OFS" : "CFS";
  return <div>
    <Link href={valueHref(options)} className="mb-2 inline-block text-sm text-cyan-300 hover:underline">← {options.view ? "선별 종목" : "가치투자 스크리너"}</Link>
    {analysis
      ? <ValueInvestingDetail company={company} data={data} analysis={analysis} options={options} marketDate={marketDate} />
      : <section className="rounded-xl border border-white/10 bg-[#111722] p-5">
          <h2 className="text-lg font-semibold">{company.name} <span className="text-sm text-zinc-400">{company.code} · {company.sector}</span></h2>
          <p className="mt-2 text-sm text-zinc-400">선택한 재무제표 범위와 기간의 공시 자료가 없습니다.</p>
          <Link className="mt-3 inline-block text-sm text-cyan-300 hover:underline" href={valueHref({ ...options, scope: alternate }, code)}>
            {alternate === "OFS" ? "별도" : "연결"} 재무제표 보기
          </Link>
          <Link className="ml-4 mt-3 inline-block text-sm text-cyan-300 hover:underline"
            href={valueHref({ ...options, basis: options.basis === "annual" ? "ttm" : "annual" }, code)}>
            {options.basis === "annual" ? "TTM" : "연간"} 재무제표 보기
          </Link>
        </section>}
  </div>;
}
