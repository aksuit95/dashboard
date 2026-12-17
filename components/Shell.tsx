"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, useCallback, useEffect, useState } from "react";
import { useMarketLiveBoard } from "@/components/MarketLiveProvider";
import { LiveMenuReporter, liveQuoteUntil, type QuoteMenu } from "@/components/LiveMenuStatus";
import { marketLiveTradingWindow } from "@/lib/market/market-live-session";

type IconName = "market" | "flow" | "company" | "global";
const groups: { icon: IconName; title: { ko: string; en: string }; items: { href: string; ko: string; en: string }[] }[] = [
  {
    icon: "market", title: { ko: "시장 한눈에", en: "Market overview" },
    items: [
      { href: "/market-live", ko: "한국시장 장중 현황", en: "Intraday market" },
      { href: "/stock-changes", ko: "종목 변화 레이더", en: "Stock change radar" },
      { href: "/events", ko: "매크로 · 실적 캘린더", en: "Macro & earnings" },
      { href: "/valuation/sectors", ko: "섹터/종목 등락률", en: "Sector & stock performance" },
      { href: "/rising", ko: "연속 상승 섹터/종목", en: "Rising sectors & stocks" },
      { href: "/stock-radar", ko: "신고가·신저가 레이더 / MDD", en: "Highs, lows & MDD" },
      { href: "/adr", ko: "시장지표 비교(ADR등)", en: "KOSPI · KOSDAQ ADR" },
      { href: "/trade", ko: "한국 수출입", en: "Korea trade" },
      { href: "/risk", ko: "공포 · 탐욕 지수", en: "Fear & greed" },
    ],
  },
  {
    icon: "flow", title: { ko: "수급 · ETF", en: "Flows & ETFs" },
    items: [
      { href: "/investor-flow/kospi200", ko: "수급지표", en: "Investor flows" },
      { href: "/market-liquidity", ko: "증시자금 · 시장지표", en: "Market liquidity" },
      { href: "/short-selling", ko: "공매도 분석", en: "Short selling" },
      { href: "/etf-holdings", ko: "ETF 보유 종목", en: "ETF holdings" },
    ],
  },
  {
    icon: "company", title: { ko: "기업 · 종목 분석", en: "Company research" },
    items: [
      { href: "/valuation", ko: "지수 밸류에이션", en: "Index valuation" },
      { href: "/valuation/stocks", ko: "개별종목 밸류에이션", en: "Stock valuation" },
      { href: "/financials", ko: "현금 · 재무건전성", en: "Cash & financial health" },
      { href: "/investment-risk", ko: "투자위험", en: "Investment risk" },
      { href: "/value-investing", ko: "워렌버핏 가치투자 분석", en: "Warren Buffett Value Analysis" },
      { href: "/minervini", ko: "미너비니 기술적 분석", en: "Minervini analysis" },
      { href: "/index-technical", ko: "지수 기술적 분석", en: "Index technical analysis" },
    ],
  },
  {
    icon: "global", title: { ko: "글로벌 · 야간 시장", en: "Global & after-hours" },
    items: [
      { href: "/proxy", ko: "글로벌 프록시", en: "Global proxy" },
      { href: "/futures", ko: "글로벌 시장", en: "Global markets" },
      { href: "/memory", ko: "메모리 가격", en: "Memory prices" },
      { href: "/single-stock", ko: "단일종목 ETF", en: "Single-stock ETF" },
      { href: "/market-hours", ko: "시장 운영시간", en: "Market hours" },
    ],
  },
];
const bottomLinks = [
  { href: "/health", ko: "데이터 수집 상태", en: "Data status" },
  { href: "/briefing", ko: "장 마감 브리핑", en: "Market briefing" },
];

function SectionIcon({ name }: { name: IconName }) {
  const paths: Record<IconName, React.ReactNode> = {
    market: <><path d="M3 13.5 7 9l3 2.5 5-6" /><path d="M11.5 5.5H15V9" /></>,
    flow: <><path d="M3 6h11m0 0-2-2m2 2-2 2M15 12H4m0 0 2-2m-2 2 2 2" /></>,
    company: <><rect x="3.5" y="3" width="11" height="12" rx="2" /><path d="M6.5 7h5M6.5 10h5M6.5 13h3" /></>,
    global: <><circle cx="9" cy="9" r="6" /><path d="M3.5 9h11M9 3c1.8 1.7 2.7 3.7 2.7 6S10.8 13.3 9 15C7.2 13.3 6.3 11.3 6.3 9S7.2 4.7 9 3Z" /></>,
  };
  return <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

function isActive(pathname: string, href: string) {
  return pathname === href || (href === "/stock-changes" && pathname.startsWith("/stock-changes/")) || (href === "/investor-flow/kospi200" && pathname.startsWith("/investor-flow/")) ||
    (href === "/value-investing" && pathname.startsWith("/value-investing/"));
}

function LiveBadge({ until, label }: { until: number; label: string }) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const remaining = until - Date.now();
    setActive(remaining > 0);
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => setActive(false), remaining);
    return () => window.clearTimeout(timer);
  }, [until]);
  if (!active) return null;

  return (
    <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-400/10 px-1.5 text-[10px] font-semibold leading-4 text-emerald-300">
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_#34d399]" />
      {label}
    </span>
  );
}

export function Shell({ children, sectorArtifactHref }: { children: React.ReactNode; sectorArtifactHref?: string }) {
  const pathname = usePathname();
  const compactValuePage = isActive(pathname, "/value-investing");
  const [lang, setLang] = useState<"ko" | "en">("ko");
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [quoteLive, setQuoteLive] = useState<{ href: QuoteMenu; until: number } | null>(null);
  const { board, failed } = useMarketLiveBoard();
  const reportLive = useCallback((href: QuoteMenu, until: number) => {
    setQuoteLive(current => {
      if (!until) return current?.href === href ? null : current;
      return current?.href === href && current.until === until ? current : { href, until };
    });
  }, []);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("dashboard-lang");
      if (saved === "en" || saved === "ko") setLang(saved);
      setCollapsed(window.localStorage.getItem("dashboard-sidebar-collapsed") === "1");
    } catch { /* The sidebar still works when storage is unavailable. */ }
  }, []);

  function toggleLang() {
    const next = lang === "ko" ? "en" : "ko";
    setLang(next);
    window.localStorage.setItem("dashboard-lang", next);
  }
  function toggleSidebar() {
    const next = !collapsed;
    setCollapsed(next);
    try { window.localStorage.setItem("dashboard-sidebar-collapsed", next ? "1" : "0"); }
    catch { /* Keep the preference for this visit. */ }
  }

  let marketLiveUntil = 0;
  if (!failed && board && (board.state === "open" || board.state === "auction")) {
    const session = marketLiveTradingWindow(board.date);
    if (session) {
      const receivedAt = Date.parse(board.collectedAt);
      for (const quote of [...board.indexes, ...board.sectorStocks]) {
        if (quote.price != null) marketLiveUntil = Math.max(marketLiveUntil, liveQuoteUntil(quote.asOf, receivedAt));
      }
      marketLiveUntil = Math.min(marketLiveUntil, session.closeAt);
    }
  }
  const sidebarLabel = lang === "ko" ? (collapsed ? "사이드바 펼치기" : "사이드바 접기") : (collapsed ? "Expand sidebar" : "Collapse sidebar");
  const current = groups.flatMap((group) => group.items).concat(bottomLinks).find((item) => isActive(pathname, item.href));

  return (
    <div data-research={pathname} className={`min-h-screen lg:grid ${collapsed ? "lg:grid-cols-[3.5rem_minmax(0,1fr)]" : "lg:grid-cols-[250px_minmax(0,1fr)]"}`}>
      <aside data-sidebar="" className="border-b border-white/[0.08] bg-[#10151c] lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto lg:border-b-0 lg:border-r">
        <div className={`flex items-center gap-3 px-4 lg:py-3 ${compactValuePage ? "py-2" : "py-4"} ${collapsed ? "lg:flex-col lg:px-2" : "lg:gap-2 lg:px-3"}`}>
          <Link prefetch={false} href="/" onClick={() => setMenuOpen(false)} className="flex min-w-0 flex-1 items-center gap-3" aria-label={lang === "ko" ? "mk리서치 홈" : "MK Research home"}>
            <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-400 text-[11px] font-extrabold tracking-[-0.06em] text-[#092019]"><svg width="25" height="25" viewBox="0 0 26 26" fill="currentColor"><path d="M2 12 7 7v16H2zm8-6 5-5v22h-5zm8 8 5-5v14h-5z"/></svg></span>
            <span className={`min-w-0 ${collapsed ? "lg:hidden" : ""}`}><span className="block text-[15px] font-bold tracking-tight text-zinc-100">{lang === "ko" ? "mk리서치" : "MK Research"}</span><span className="mt-0.5 block whitespace-nowrap text-[10px] tracking-wide text-zinc-500">MARKET RESEARCH</span></span>
          </Link>
          <button type="button" onClick={toggleLang} className={`rounded-md border border-white/10 px-2 py-1 text-[11px] font-semibold text-zinc-400 transition hover:border-white/20 hover:text-white focus-visible:outline-2 focus-visible:outline-emerald-400 ${collapsed ? "lg:hidden" : ""}`} aria-label={lang === "ko" ? "Switch to English" : "한국어로 전환"}>{lang === "ko" ? "EN" : "KO"}</button>
          <button type="button" onClick={toggleSidebar} aria-expanded={!collapsed} aria-controls="main-navigation" aria-label={sidebarLabel} title={sidebarLabel} className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 text-zinc-300 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-emerald-400 lg:inline-flex">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2.5" y="3.5" width="13" height="11" rx="2" />
              <path d="M6 4v10" />
              <path d={collapsed ? "m9 6.5 2.5 2.5L9 11.5" : "M11.5 6.5 9 9l2.5 2.5"} />
            </svg>
          </button>
          <button type="button" onClick={() => setMenuOpen((open) => !open)} aria-expanded={menuOpen} aria-controls="main-navigation" aria-label={lang === "ko" ? (menuOpen ? "메뉴 닫기" : "메뉴 열기") : (menuOpen ? "Close menu" : "Open menu")} className="rounded-lg border border-white/10 p-2 text-zinc-300 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-emerald-400 lg:hidden">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">{menuOpen ? <path d="m4 4 10 10M14 4 4 14" /> : <path d="M3 5h12M3 9h12M3 13h12" />}</svg>
          </button>
        </div>
        {!compactValuePage && <div className="flex items-center justify-between border-t border-white/[0.06] px-5 py-2.5 text-xs text-zinc-500 lg:hidden"><span>{lang === "ko" ? "현재 화면" : "Current page"}</span><span className="font-medium text-zinc-300">{pathname === "/health" && lang === "ko" ? "수집 상태" : current?.[lang] ?? "mk리서치"}</span></div>}
        <nav id="main-navigation" aria-label={lang === "ko" ? "주요 메뉴" : "Main navigation"} className={`${menuOpen ? "block" : "hidden"} border-t border-white/[0.06] px-3 pb-5 pt-2 ${collapsed ? "lg:hidden" : "lg:block"} lg:border-t-0 lg:pb-2 lg:pt-0`}>
          {groups.map((group) => (
            <section key={group.icon} className="mb-4 lg:mb-1">
              <h2 className="flex items-center gap-2 px-2.5 pb-1.5 pt-2 text-[11px] font-semibold tracking-wide text-zinc-400 lg:pb-0 lg:pt-1"><span className="text-emerald-400/80"><SectionIcon name={group.icon} /></span>{group.title[lang]}</h2>
              <ul className="space-y-0.5 lg:space-y-0">
                {group.items.map((item) => {
                  const active = isActive(pathname, item.href);
                  const until = item.href === "/market-live" ? marketLiveUntil
                    : quoteLive?.href === item.href && active ? quoteLive.until : 0;
                  return (
                    <Fragment key={item.href}>
                      <li>
                        <Link prefetch={false} href={item.href} onClick={() => setMenuOpen(false)} aria-current={active ? "page" : undefined} className={`relative flex items-center gap-2 rounded-lg px-3 py-2 text-[13px] leading-5 transition focus-visible:outline-2 focus-visible:outline-emerald-400 lg:py-1 ${active ? "bg-emerald-400/10 font-semibold text-emerald-300 before:absolute before:bottom-1 before:left-0 before:top-1 before:w-0.5 before:rounded-full before:bg-emerald-400" : "text-zinc-300 hover:bg-white/[0.05] hover:text-zinc-100"}`}>
                          <span>{item[lang]}</span>
                          {until > 0 && <LiveBadge until={until} label={lang === "ko" ? "실시간" : "Live"} />}
                        </Link>
                      </li>
                      {item.href === "/valuation/sectors" && sectorArtifactHref && (
                        <li>
                          <a
                            href={sectorArtifactHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => setMenuOpen(false)}
                            className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-[13px] leading-5 text-zinc-300 transition hover:bg-white/[0.05] hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-emerald-400 lg:py-1"
                          >
                            <span>{lang === "ko" ? "미국·일본·중국 섹터 등락률" : "US / Japan / China sectors"}</span>
                            <span aria-hidden="true" className="text-zinc-500">↗</span>
                            <span className="sr-only">{lang === "ko" ? "새 탭에서 열기" : "Opens in a new tab"}</span>
                          </a>
                        </li>
                      )}
                    </Fragment>
                  );
                })}
              </ul>
            </section>
          ))}
          <div className="mt-5 border-t border-white/[0.07] pt-3 lg:mt-1 lg:pt-1">
            {bottomLinks.map(item => (
              <Link prefetch={false} key={item.href} href={item.href} onClick={() => setMenuOpen(false)} aria-current={pathname === item.href ? "page" : undefined}
                className={`block rounded-lg px-3 py-2 text-xs transition focus-visible:outline-2 focus-visible:outline-emerald-400 lg:py-1.5 ${pathname === item.href ? "bg-emerald-400/10 font-semibold text-emerald-300" : "text-zinc-400 hover:bg-white/5 hover:text-zinc-200"}`}>
                {item[lang]} {item.href === "/health" && <span aria-hidden="true" className="float-right">↗</span>}
              </Link>
            ))}
          </div>
        </nav>
      </aside>
      <div className="min-w-0">
        <main className={`mx-auto max-w-6xl px-4 lg:px-8 lg:py-6 ${compactValuePage ? "py-2" : "py-6"}`}>
          <LiveMenuReporter.Provider value={reportLive}>{children}</LiveMenuReporter.Provider>
        </main>
        <footer className={`px-4 text-xs text-zinc-500 lg:px-8 lg:pb-8 ${compactValuePage ? "pb-3" : "pb-8"}`}>정보 제공용이며 투자 권유나 매매 신호가 아닙니다. 시세는 개인 화면용으로만 사용합니다.</footer>
      </div>
    </div>
  );
}
