import { krxCloseTime } from "@/config/market-calendar";
import { usCloseDate, usRegularCloseAt } from "@/lib/market/daily-close";
import { readLiquidityPublication } from "@/lib/sources/market-liquidity-publication";
import { readProxyPublication } from "@/lib/sources/proxy-publication";
import { fetchFxAtUsClose } from "@/lib/sources/us-regular-close";
import { observed, readJson } from "./flows";
import type { MarketContext } from "./board";
import { recentSessions } from "./prices";
import { percent, positive, signed } from "./rank";

type Dated = { date: string };

function recentUsSessions(date: string) {
  const dates = [date];
  while (dates.length < 6) dates.push(usCloseDate(new Date(usRegularCloseAt(dates.at(-1)!) - 1)));
  return dates;
}

function change(current: number | undefined, previous: number | undefined) {
  return positive(current) && positive(previous) ? signed(percent(current, previous)) : "자료 없음";
}

function range(previous: string | undefined, date: string | null | undefined) {
  return previous && date ? `${previous} → ${date}` : date ?? "비교일 미확인";
}

export async function loadFiveSessionMarketContext(krDate: string | null, now: Date): Promise<MarketContext[]> {
  const usDate = usCloseDate(now);
  const usPrevious = recentUsSessions(usDate)[5];
  const usBasis = "미국 정규장 종가 · 뉴욕 거래일";
  const [proxy, liquidity, sox, soxMeta, previousFx] = await Promise.all([
    readProxyPublication().catch(() => null),
    readLiquidityPublication().catch(() => null),
    readJson<{ date: string; value: number }[]>("public/data/market-indicators-live/sox.json"),
    readJson<{ status: string; source: string; basis: string; asOf: string; fetchedAt: string }>("public/data/market-indicators-live/sox.meta.json"),
    fetchFxAtUsClose(usPrevious, now, true).catch(() => null),
  ]);
  const currentSox = soxMeta?.asOf === usDate && soxMeta.source === "Yahoo Finance ^SOX" &&
    soxMeta.basis === `${usBasis} (ET)` && observed(soxMeta.fetchedAt, now) && soxMeta.status === "ok"
    ? sox?.find(row => row.date === usDate)?.value : undefined;
  const currentUs = proxy && proxy.usAsOf === usDate && proxy.fxCloseAt &&
    Date.parse(proxy.fxCloseAt) === usRegularCloseAt(usDate) && observed(proxy.usFetchedAt, now) ? proxy : null;
  const currentFx = currentUs?.fx.find(row => row.date === usDate)?.close;
  const usRange = range(usPrevious, usDate);
  const cards: MarketContext[] = [
    { label: "필라델피아 반도체지수", value: change(currentSox, sox?.find(row => row.date === usPrevious)?.value),
      date: usRange, basis: usBasis, href: "/risk" },
    { label: "SK하이닉스 ADR", value: change(currentUs?.adr.find(row => row.date === usDate)?.close,
      currentUs?.adr.find(row => row.date === usPrevious)?.close), date: usRange, basis: usBasis, href: "/proxy" },
    { label: "미국장 마감 원·달러", value: change(currentFx, previousFx?.close), date: usRange,
      basis: `미국 정규장 마감 시각${positive(currentFx) ? ` · ${currentFx.toLocaleString("ko-KR", { maximumFractionDigits: 2 })}원` : ""}`,
      href: "/proxy" },
  ];
  const krPrevious = krDate ? recentSessions(krDate, 6)[5] : undefined;
  for (const market of ["KOSPI", "KOSDAQ"] as const) {
    const series = liquidity?.[market].value;
    const validDates = krDate && krPrevious && krxCloseTime(krDate) === "15:30" && krxCloseTime(krPrevious) === "15:30";
    const current = validDates ? series?.find(row => row.date === krDate)?.close : undefined;
    const previous = validDates ? series?.find(row => row.date === krPrevious)?.close : undefined;
    cards.push({ label: market, value: change(current, previous), date: range(krPrevious, krDate),
      href: "/market-liquidity", basis: "KRX 정규장 15:30 KST" });
  }

  function kofiaCard<T extends Dated>(label: string, series: T[] | undefined, amount: (row: T) => number): MarketContext {
    const current = krDate ? series?.findLast(row => row.date <= krDate) : undefined;
    const earlierDate = current ? recentSessions(current.date, 6)[5] : undefined;
    const previous = series?.find(row => row.date === earlierDate);
    const latestAmount = current ? amount(current) : undefined;
    const value = current && previous && positive(latestAmount) && positive(amount(previous))
      ? signed((latestAmount - amount(previous)) / 1e12, "조원") : "자료 없음";
    return { label, value, date: range(earlierDate, current?.date), href: "/market-liquidity",
      basis: `금투협 원본 기준일${positive(latestAmount) ? ` · ${(latestAmount / 1e12).toFixed(1)}조원` : ""}` };
  }
  cards.push(kofiaCard("투자자예탁금", liquidity?.balance.value, row => row.deposits),
    kofiaCard("신용융자 잔고", liquidity?.loans.value, row => row.total));
  return cards;
}
