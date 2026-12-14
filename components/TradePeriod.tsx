"use client";

import { useEffect, useMemo, useState } from "react";
import { periods, preliminaryView, type Cut, type Preliminary } from "@/lib/market/trade-preliminary";

export const preliminaryUrls = {
  exports: "https://www.data.go.kr/data/15157908/openapi.do",
  imports: "https://www.data.go.kr/data/15157901/openapi.do",
};

export function useTradePeriod() {
  const [active, setActive] = useState(false);
  const [item, setItem] = useState("전체상품");
  const [cut, setCut] = useState<Cut>();
  const [snapshot, setSnapshot] = useState<Preliminary>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!active || snapshot) return;
    const controller = new AbortController();
    setError(false);
    fetch("/data/market-indicators-live/korea-trade-preliminary.json", { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        preliminaryView(data, "전체상품");
        if (!controller.signal.aborted) setSnapshot(data);
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [active, snapshot]);
  const view = useMemo(() => snapshot && preliminaryView(snapshot, item, cut), [snapshot, item, cut]);
  const reset = () => { setActive(false); setItem("전체상품"); setCut(undefined); };
  return { active, setActive, item, setItem, setCut, view, snapshot, error, reset };
}

export function TradePeriod({ state, onChange }: { state: ReturnType<typeof useTradePeriod>; onChange: () => void }) {
  const { active, setActive, view, snapshot, item } = state;
  return <div className="mb-3 space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="수출입 통계 구분" className="flex rounded-lg bg-black/25 p-1">
        {["월별", "10일 단위 잠정치"].map((label, index) =>
          <button key={label} type="button" aria-pressed={active === !!index}
            onClick={() => { setActive(!!index); onChange(); }}
            className={"rounded-md px-3 py-2 text-sm " + (active === !!index ? "bg-sky-400/20 font-semibold text-sky-100" : "text-zinc-400 hover:text-white")}>{label}</button>)}
      </div>
      {active && view && <>
        <select className="rounded-lg border border-white/15 bg-[#151a22] px-3 py-2 text-sm text-white" aria-label="잠정치 품목" value={item}
          onChange={event => { state.setItem(event.target.value); onChange(); }}>
          {view.items.map(label => <option key={label} value={label}>{label === "전체상품" ? "전체 상품" : label}</option>)}
        </select>
        <div role="group" aria-label="누계 기간" className="flex gap-1">
          {Object.entries(periods).map(([key, label]) =>
            <button key={key} type="button" aria-pressed={view.cut === key} onClick={() => { state.setCut(key as Cut); onChange(); }}
              className={"rounded-md px-2.5 py-2 text-xs " + (view.cut === key ? "bg-white/15 text-white" : "text-zinc-400 hover:bg-white/5")}>{label}</button>)}
        </div>
      </>}
    </div>
    {active && <p role="status" className="text-xs leading-5 text-zinc-400">
      {!view ? state.error ? "잠정치를 불러오지 못했습니다." : "잠정치를 불러오는 중입니다." : <>
        관세청 {(["exports", "imports"] as const).map(flow =>
          <a key={flow} className="mr-1 underline underline-offset-2" href={preliminaryUrls[flow]} target="_blank" rel="noreferrer">{flow === "exports" ? "수출" : "수입"}</a>)}
        · 매월 같은 기간의 누계 · 성질별 분류로 월별 HS 품목과 범위가 다릅니다.
        {(["exports", "imports"] as const).map(flow => {
          const date = view.series[flow]?.meta.asOf;
          const label = flow === "exports" ? "수출" : "수입";
          return date === view.latest ? null : <span key={flow} className="ml-2 text-amber-300">{label} {date ? date + "까지 수집" : snapshot?.[flow] ? "미제공 품목" : "자료 수집 대기"}</span>;
        })}
      </>}
    </p>}
  </div>;
}
