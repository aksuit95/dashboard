import Link from "next/link";
import type { MarketContext } from "@/lib/stock-changes/board";

export function MarketContextCards({ cards, weekly }: { cards: MarketContext[]; weekly: boolean }) {
  if (!cards.length) return null;
  return <section aria-label={weekly ? "5거래일 시장 배경" : "시장 배경"} className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
    {cards.map(item => <Link href={item.href} key={item.label} className="rounded-lg border border-white/10 bg-[#151a22] px-3 py-2.5 hover:border-white/25">
      <span className="block text-xs text-zinc-400">{item.label}</span>
      <strong className="mt-0.5 block text-sm tabular-nums text-zinc-100">{item.value}</strong>
      <span className="mt-0.5 block text-[11px] text-zinc-400">{item.date} · {item.basis}</span>
    </Link>)}
  </section>;
}
