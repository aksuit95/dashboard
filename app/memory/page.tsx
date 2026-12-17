"use client";

import { useId, useState } from "react";
import board from "@/data/memory/board.json";

type Product = Exclude<keyof typeof board, "flash128" | "dram5">;
type Prices = Record<string, { time: string; usd: number }>;
const ranges = ["1개월", "3개월", "6개월", "1년", "2년", "전체"];
const durations = [1, 3, 6, 12, 24, 0];
const money = (value: number) => "$" + value.toFixed(3).replace(/(\.\d\d)0$/, "$1");


type Choice = [Product, string];

function PriceChart({ prices, contract, months, picker }: {
  prices: Prices; contract: boolean; months: number; picker: React.ReactNode;
}) {
  const id = useId();
  const [index, setIndex] = useState<number | null>(null);
  const all = Object.entries(prices).sort(([a], [b]) => a.localeCompare(b));
  const latest = all[all.length - 1];
  const start = new Date(latest[0]);
  const day = start.getUTCDate();
  start.setUTCMonth(start.getUTCMonth() - months, 1);
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  start.setUTCDate(Math.min(day, lastDay));
  const rows = all.filter(([date]) => !months || Date.parse(date) >= start.getTime());
  const last = rows.length - 1;
  const long = Date.parse(latest[0]) - Date.parse(rows[0][0]) > 180 * 86400000;
  const short = (date: string) => (long || contract ? date.slice(0, 7) : date.slice(5)).replace("-", ".");
  const activeLabel = (i: number) => rows[i][1].time.slice(0, 10);
  const values = rows.map(([, p]) => p.usd);
  const low = Math.min(...values), high = Math.max(...values);
  const change = (values[last] / values[0] - 1) * 100;
  const color = contract ? "#b6a0ff" : "#43dfc0";
  const firstTime = Date.parse(rows[0][0]);
  const points = rows.map(([date, { usd }]) => ({
    x: last ? 100 * (Date.parse(date) - firstTime) / (Date.parse(latest[0]) - firstTime) : 50,
    y: high === low ? 50 : 89 - (usd - low) * 78 / (high - low),
  }));
  const line = points.map(({ x, y }, i) => (i ? "L" : "M") + x + " " + y).join(" ");
  const active = index ?? last;
  const label = contract ? "계약가격" : "스팟";
  return (
    <section className="border-t border-white/8 px-5 py-5 sm:px-6">
      <div className="flex items-center justify-between gap-2 text-xs">
        <h3 className="flex items-center gap-2 text-sm font-semibold" style={{ color }}>
          <span className={contract ? "size-2 rounded-sm" : "size-2 rounded-full"} style={{ background: color }} />
          {label}
        </h3>
        {picker}
      </div>
      <div className="mt-1 flex flex-wrap items-baseline justify-between gap-1">
        <strong className="text-[28px] font-semibold tracking-tight">{money(values[last])}</strong>
        {last > 0 && <span className="text-xs text-zinc-400">기간 등락
          <b className={"ml-2 text-sm " + (change > 0 ? "text-rose-400" : change < 0 ? "text-blue-400" : "text-zinc-300")}>
            {change > 0 ? "+" : ""}{change.toFixed(2)}%
          </b>
        </span>}
      </div>
      <p className="text-xs text-zinc-400">
        <time title={latest[1].time}>{activeLabel(last).replaceAll("-", ".")}</time> 기준 · {contract ? "월별" : "세션"} 평균가 · {rows.length}건
      </p>
      <div className="relative mt-4 mr-14 h-28 select-none">
        {[11, 50, 89].map((y, i) => high !== low || i === 1 ? (
          <div key={y} className="absolute w-full border-t border-dashed border-white/10" style={{ top: y + "%" }}>
            <span className="absolute left-full ml-2 -translate-y-1/2 text-[11px] text-zinc-400">{money([high, (high + low) / 2, low][i])}</span>
          </div>
        ) : null)}
        <svg className="absolute size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop stopColor={color} stopOpacity=".22" /><stop offset="1" stopColor={color} stopOpacity="0" />
          </linearGradient></defs>
          {last > 0 && <path d={line + " L100 100 H0 Z"} fill={"url(#" + id + ")"} />}
          <path d={line} fill="none" stroke={color} strokeWidth="2.25" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {points.map(({x, y}, i) => (active === i || last < 15) &&
          <span key={i} className={"absolute -translate-1/2 border-2 border-[#151922] " + (contract ? "rounded-sm " : "rounded-full ") + (active === i ? "size-3" : "size-2.5")}
            style={{ left: x + "%", top: y + "%", background: color }} />)}
        {index !== null && <div className="absolute inset-y-0 border-l border-white/30" style={{ left: points[active].x + "%" }}>
          <div className="absolute -top-3 z-10 rounded-md border border-white/15 bg-zinc-950 px-2 py-1 text-xs whitespace-nowrap shadow-lg"
            style={{ transform: "translateX(-" + points[active].x + "%)" }}>
            {activeLabel(active)} · {money(values[active])}
          </div>
        </div>}
        <input type="range" aria-label={label + " 날짜별 가격"} min={0} max={last} value={active}
          aria-valuetext={activeLabel(active) + " " + money(values[active])}
          className="absolute inset-0 size-full cursor-crosshair opacity-0"
          onFocus={() => setIndex(active)} onBlur={() => setIndex(null)}
          onChange={e => setIndex(Number(e.target.value))}
          onPointerLeave={() => setIndex(null)}
          onPointerMove={e => {
            const box = e.currentTarget.getBoundingClientRect();
            const x = 100 * (e.clientX - box.left) / box.width;
            setIndex(points.reduce((best, p, i) => Math.abs(p.x - x) < Math.abs(points[best].x - x) ? i : best, 0));
          }} />
      </div>
      <div className="mt-1 mr-14 flex justify-between text-[11px] text-zinc-400">
        <span>{short(rows[0][0])}</span>{last > 1 && <span>{short(new Date((firstTime + Date.parse(latest[0])) / 2).toISOString().slice(0, 10))}</span>}
        {last > 0 && <span>{short(latest[0])}</span>}
      </div>
      {last === 0 && <p className="mt-2 text-xs text-zinc-400">기간 내 발표가 한 건입니다.</p>}
    </section>
  );
}

function Panel({ title, options, months }: { title: string; options: Choice[]; months: number }) {
  const linked = title === "NAND";
  const [spot, setSpot] = useState<Product>(options[0][0]);
  const [dramContract, setDramContract] = useState<Product>(options[0][0]);
  const contract = linked ? spot : dramContract;
  function picker(isContract: boolean) {
    if (linked && isContract) {
      return <span className="py-2 text-sm text-zinc-300">{options.find(([key]) => key === spot)?.[1]}</span>;
    }
    return <select aria-label={linked ? "NAND 스팟·계약가격 공통 규격" : title + (isContract ? " 계약가격 규격" : " 스팟 규격")}
      className="cursor-pointer rounded-lg border border-white/10 bg-[#202632] px-2 py-1.5 text-sm"
      value={isContract ? contract : spot}
      onChange={e => (isContract ? setDramContract : setSpot)(e.target.value as Product)}>
      {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select>;
  }
  return <article className="min-w-0 rounded-2xl border border-white/10 bg-[#141821] shadow-lg">
    <h2 className="px-5 py-3 text-xl font-semibold tracking-tight sm:px-6">{title}</h2>
    <PriceChart key={spot + months + "s"} prices={board[spot].spot} contract={false} months={months} picker={picker(false)} />
    <PriceChart key={contract + months + "c"} prices={board[contract].contract} contract months={months} picker={picker(true)} />
  </article>;
}

function Ddr5Panel({ months }: { months: number }) {
  return (
    <article className="mb-4 overflow-hidden rounded-2xl border border-white/10 bg-[#141821] shadow-lg">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 sm:px-6">
        <h2 className="text-xl font-semibold tracking-tight">DDR5</h2>
        <p className="text-xs text-zinc-400">16Gb 칩 1개 기준 · USD</p>
      </header>
      <div className="grid md:grid-cols-2 md:divide-x md:divide-white/10">
        <PriceChart key={"chip" + months} prices={board.dram5.spot} contract={false} months={months}
          picker={<span className="text-right text-sm text-zinc-300">16Gb · 4800/5600</span>} />
        <PriceChart key={"die" + months} prices={board.dram5.chipContract} contract months={months}
          picker={<span className="text-right text-sm text-zinc-300">16Gb · 월 고정가</span>} />
      </div>
    </article>
  );
}

export default function MemoryPage() {
  const [period, setPeriod] = useState(ranges.length - 1);
  return <div className="tabular-nums">
    <header className="mb-5 flex flex-wrap items-center justify-between gap-4">
      <div><h1 className="text-2xl font-semibold tracking-tight">메모리 가격</h1>
        <p className="mt-2 text-sm text-zinc-400">글로벌 DRAM · NAND 가격 추이 &nbsp; / &nbsp; USD</p>
      </div>
      <div className="flex flex-wrap rounded-xl border border-white/10 bg-white/5 p-1">
        {ranges.map((label, i) => <button key={label} aria-pressed={period === i} onClick={() => setPeriod(i)}
          className={"cursor-pointer rounded-lg px-2.5 sm:px-4 py-2 text-xs font-medium " + (period === i ? "bg-emerald-300/15 text-emerald-300" : "text-zinc-400 hover:text-white")}>{label}</button>)}
      </div>
    </header>
    <Ddr5Panel months={durations[period]} />
    <div className="grid gap-4 md:grid-cols-2">
      <Panel title="DDR4" months={durations[period]} options={[["dram8", "DDR4 8Gb"], ["dram16", "DDR4 16Gb"]]} />
      <Panel title="NAND" months={durations[period]} options={[["flash64", "MLC 64Gb"], ["flash32", "MLC 32Gb"]]} />
    </div>
    <footer className="mt-5 space-y-1 text-xs leading-5 text-zinc-400">
      <p>DDR5 계약가는 16Gb 칩 기준이며, 공개 자료에는 속도 등급이 별도로 표시되지 않습니다.</p>
      <p>NAND는 스팟에서 규격을 선택하면 계약가도 함께 바뀝니다. DDR4는 두 규격을 따로 선택할 수 있습니다.</p>
      <p>각 차트는 마지막 발표일에서 거꾸로 기간을 잡습니다. 등락률은 표시된 첫 가격 대비이며, 차트마다 날짜와 가격 눈금이 다릅니다.</p>
      <p>DDR4 스팟은 3200, NAND 계약가는 메모리카드·UFD용입니다. 계약가는 공개가 늦어질 수 있습니다.</p>
      <p>대만 시간(UTC+8) 기준 · <a className="underline" href="https://www.dramexchange.com/">DRAMeXchange</a> · <a className="underline" href="https://github.com/gregthomasschuck-cell/memory-price-tracker">TrendForce 가격 이력</a> · <a className="underline" href="https://github.com/inandout-kr/memory-spot">스팟 과거 자료</a> · <a className="underline" href="https://web.archive.org/web/*/https://www.trendforce.com/price/flash/flash_spot">NAND 계약가 보관본</a> · <a className="underline" href="https://www.trendforce.com/price/dram/dram_spot">DDR5 스팟</a></p>
      <p>DDR5 칩 계약가 · <a className="underline" href="https://market.vlsi.kr/ko/markets/memory/ddr5-16gb-die/">VLSI Korea Research</a> · <a className="underline" href="https://file.teamgroupinc.com/about/corporate-information-session/2026/2026-q4-tw.pdf#page=17">TEAMGROUP / TrendForce</a> · <a className="underline" href="https://ksgc.co.kr/press/156791678">산업통상부 수출입 동향</a></p>
    </footer>
  </div>;
}
