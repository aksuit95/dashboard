"use client";

import { useState, type ReactNode } from "react";

export function ValueDetailPanels({ panels }: { panels: { label: string; content: ReactNode }[] }) {
  const [active, setActive] = useState(0);
  return <div className="space-y-2.5">
    <nav aria-label="종목 상세 보기" className="flex flex-wrap gap-0.5 rounded-lg border border-white/10 bg-[#111722] p-1 sm:gap-1">
      {panels.map(({ label }, index) => <button key={label} type="button" aria-pressed={index === active} aria-controls="value-detail-panel"
        onClick={() => setActive(index)} className={`rounded px-1.5 py-1.5 text-[11px] font-medium sm:px-2.5 sm:text-xs ${index === active ? "bg-cyan-300/15 text-cyan-100" : "text-zinc-400 hover:text-zinc-100"}`}>
        {label}
      </button>)}
    </nav>
    <div id="value-detail-panel" aria-label={panels[active].label} role="region" key={active}>{panels[active].content}</div>
  </div>;
}

export function ValueDetailPages({ pages, label }: { pages: ReactNode[]; label: string }) {
  const [page, setPage] = useState(0);
  return <>
    {pages[page]}
    {pages.length > 1 && <nav aria-label={label} className="mt-2 flex items-center justify-end gap-3 text-xs text-zinc-400">
      <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}
        className="rounded border border-white/15 px-2 py-1 text-zinc-200 disabled:opacity-40">이전</button>
      <span aria-live="polite">{page + 1} / {pages.length}</span>
      <button type="button" disabled={page === pages.length - 1} onClick={() => setPage(page + 1)}
        className="rounded border border-white/15 px-2 py-1 text-zinc-200 disabled:opacity-40">다음</button>
    </nav>}
  </>;
}
