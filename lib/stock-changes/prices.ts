import { krxCloseTime } from "@/config/market-calendar";
import { shiftDate } from "@/lib/market/market-hours";
import { marketLiveTradingWindow } from "@/lib/market/market-live-session";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { fetchKrxDailyObservations } from "@/lib/sources/krx-daily-prices";
import { requestKrxOpenApi } from "@/lib/sources/krx-openapi";
import { readMarketLiveRotationFrame } from "@/lib/sources/market-live-archive";
import { readSectorPublication } from "@/lib/sources/sector-publication";
import { parseRadarQuotes, radarMarkets, type KrxRadarQuote } from "@/lib/stock-radar/krx";
import type { RadarSnapshot } from "@/lib/stock-radar/model";
import { readStockRadar } from "@/lib/stock-radar/publication";
import { readStockReturns } from "@/lib/stock-returns/publication";
import { readMarketCaps } from "@/lib/valuation/market-caps";
import { closingActivity, closingTurnovers } from "./closing-activity";
import { codePattern, positive, type Stock } from "./rank";

export type SourceStatus = {
  name: string; href: string; date: string | null; detail: string; state: "used" | "context" | "missing";
  observedAt?: string;
};

export function previousSession(date: string) {
  return reviewedCloseSession(new Date(`${date}T08:00:00+09:00`), 0);
}

function previousOrdinarySession(date: string) {
  try {
    const previous = previousSession(date);
    return krxCloseTime(previous) === "15:30" ? previous : previousSession(previous);
  } catch { return null; }
}

export function recentSessions(date: string, count: number) {
  const dates = [date];
  while (dates.length < count) {
    try { dates.push(previousSession(dates.at(-1)!)); }
    catch { break; }
  }
  return dates;
}

type OfficialDay = { rows: Map<string, KrxRadarQuote>; fetchedAt: string; markets: number };
type DailyObservation = Awaited<ReturnType<typeof fetchKrxDailyObservations>>[number];
export type SavedPricePairs = ReadonlyMap<string, Readonly<Record<string, [number, number]>>>;

async function officialDay(date: string): Promise<OfficialDay> {
  const rows = new Map<string, KrxRadarQuote>();
  if (!process.env.KRX_API_KEY || krxCloseTime(date) !== "15:30") return { rows, fetchedAt: "", markets: 0 };
  const results = await Promise.allSettled(radarMarkets.map(async market => {
    const source = market === "KOSPI" ? "sto/stk_bydd_trd" : "sto/ksq_bydd_trd";
    const payload = await requestKrxOpenApi(source, date.replaceAll("-", ""), (url, options) =>
      fetch(url, { ...options, signal: AbortSignal.timeout(4500) }));
    const quotes = parseRadarQuotes(payload, market, date);
    const benchmark = market === "KOSPI" ? "005930" : "086520";
    const [daily] = await fetchKrxDailyObservations(benchmark, date, limitedFetch, 1, 10);
    if (!positive(daily?.close) || quotes[benchmark]?.close !== daily.close) throw new Error("KRX 정규장 종가 교차검증 실패");
    return quotes;
  }));
  for (const result of results) {
    if (result.status === "fulfilled") for (const [code, quote] of Object.entries(result.value)) {
      if (quote?.volume) rows.set(code, quote);
    }
  }
  return { rows, fetchedAt: new Date().toISOString(), markets: results.filter(result => result.status === "fulfilled").length };
}

const limitedFetch: typeof fetch = (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(3000) });

async function naverCloses(date: string, codes: string[], count: number, full: boolean) {
  const rows = new Map<string, Map<string, DailyObservation>>();
  if (!codes.length) return rows;
  const deadline = AbortSignal.timeout(full ? 180_000 : 6_000);
  const fetcher: typeof fetch = (url, options) =>
    fetch(url, { ...options, signal: AbortSignal.any([deadline, AbortSignal.timeout(2500)]) });
  async function read(code: string) {
    try {
      const points = await fetchKrxDailyObservations(code, date, fetcher, count, 10);
      rows.set(code, new Map(points.filter(point => krxCloseTime(point.date) === "15:30").map(point => [point.date, point])));
    } catch { /* Unavailable explicit KRX closes stay missing. */ }
  }
  const probes = ["005930", "000660"].filter(code => full || codes.includes(code));
  if (!probes.length) probes.push(...codes.slice(0, 2));
  await Promise.all(probes.map(read));
  if (!rows.size) return rows;
  const candidates = codes.filter(code => !probes.includes(code));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(full ? 24 : 16, candidates.length) }, async () => {
    while (!deadline.aborted && next < candidates.length) await read(candidates[next++]);
  }));
  return rows;
}

function nextTradingWindow(date: string) {
  for (let i = 1; i <= 10; i++) {
    const next = shiftDate(date, i), window = marketLiveTradingWindow(next);
    if (window) return { date: next, ...window };
  }
  return null;
}

function archivedBaseline(date: string, now: Date) {
  const closes = new Map<string, number>();
  if (krxCloseTime(date) !== "15:30" || process.env.VERCEL === "1") return { closes, observedAt: undefined };
  const next = nextTradingWindow(date);
  if (!next) return { closes, observedAt: undefined };
  const conflicts = new Set<string>();
  let observedAt: string | undefined;
  // A frame's close is its dedicated prior KRX reference, never its intraday price.
  for (let minute = 0; minute < 6; minute++) {
    const from = next.openAt + minute * 60_000;
    if (from > now.getTime()) break;
    const frame = readMarketLiveRotationFrame(next.date, date, from, Math.min(from + 59_999, now.getTime()));
    if (!frame) continue;
    observedAt = frame.collectedAt;
    for (const stock of frame.stocks) {
      if (positive(stock.close)) {
        if (closes.has(stock.code) && closes.get(stock.code) !== stock.close) conflicts.add(stock.code);
        closes.set(stock.code, stock.close);
      }
    }
  }
  for (const code of conflicts) closes.delete(code);
  return { closes, observedAt };
}

function radarHistory(snapshot: RadarSnapshot | null, code: string, before: string) {
  const series = snapshot?.series[code];
  if (!snapshot || !series || !Array.isArray(series.prices) || series.prices.length > snapshot.dates.length ||
      !series.prices.every(positive)) return [];
  return snapshot.dates.slice(-series.prices.length).flatMap((date, i) =>
    date < before ? [{ date, close: series.prices[i] }] : []);
}

export async function loadPrices(date: string, now: Date, savedPairs?: SavedPricePairs) {
  const [radar, sectors, caps, returns] = await Promise.all([
    readStockRadar().catch(() => null), readSectorPublication().catch(() => null),
    readMarketCaps().catch(() => null), readStockReturns().catch(() => null),
  ]);
  const seen = (stamp: string) => Date.parse(stamp) <= now.getTime();
  const snapshot = radar && radar.asOf <= date && seen(radar.fetchedAt) ? radar : null;
  const capsDay = caps?.priceTime === "15:30 KST" && caps.asOf <= date && seen(caps.fetchedAt) ? caps : null;
  const returnsDay = returns?.priceTime === "15:30 KST" && returns.asOf <= date && seen(returns.fetchedAt) ? returns : null;
  const industry = new Map<string, Pick<Stock, "name" | "market" | "sector">>();
  const sectorPrices = new Map<string, Map<string, number>>();
  for (const [universe, days] of Object.entries(sectors?.snapshots ?? {})) {
    const day = Object.keys(days).sort().findLast(value => value <= date && seen(days[value].fetchedAt));
    if (!day || day < shiftDate(date, -30)) continue;
    for (const row of days[day].rows) {
      if (!codePattern.test(row.code) || !row.name || row.tradable === false) continue;
      industry.set(row.code, { name: row.name, market: universe === "kospi200" ? "KOSPI" : "KOSDAQ", sector: row.sector });
    }
    for (const [key, daily] of Object.entries(days)) {
      if (key > date || krxCloseTime(key) !== "15:30" || !seen(daily.fetchedAt)) continue;
      const prices = sectorPrices.get(key) ?? new Map<string, number>();
      if (!sectorPrices.has(key)) sectorPrices.set(key, prices);
      for (const row of daily.rows) if (row.tradable !== false && positive(row.price)) prices.set(row.code, row.price);
    }
  }
  const securities = new Map<string, Stock>([...industry].map(([code, row]) => [code, { ...row, code }]));
  for (const row of snapshot?.rows ?? []) securities.set(row.code, { code: row.code, name: row.name, market: row.market, sector: industry.get(row.code)?.sector });
  const dates = recentSessions(date, 5);
  const captures = dates.slice(0, 4).map((day, i) => closingActivity(day, dates[i + 1], now));
  const trades = captures.map(capture => new Map(capture?.stocks.map(row => [row.code, row])));
  const previous = dates[1] ?? null;
  const savedToday = savedPairs?.get(date);
  const [official, archived] = await Promise.all([
    Promise.all(dates.slice(0, 2).map(day => officialDay(day))),
    Promise.all(dates.map(day => Promise.resolve().then(() => archivedBaseline(day, now)).catch(() => ({ closes: new Map<string, number>(), observedAt: undefined })))),
  ]);
  const exactRadar = snapshot?.asOf === date;
  const radarRows = new Map(snapshot?.rows.map(row => [row.code, row]));
  const returnRows = new Map(Object.values(returnsDay?.markets ?? {}).flat().map(row => [row.code, row.price]));
  const savedClose = (code: string, i: number) =>
    krxCloseTime(dates[i]) === "15:30" ? official[i]?.rows.get(code)?.close ??
      (snapshot?.asOf === dates[i] ? radarRows.get(code)?.close ?? undefined : undefined) ??
      (capsDay?.asOf === dates[i] ? capsDay.closes[code] ?? undefined : undefined) ??
      (returnsDay?.asOf === dates[i] && positive(returnRows.get(code)) ? returnRows.get(code)! : undefined) ??
      trades[i]?.get(code)?.price ?? savedPairs?.get(dates[i])?.[code]?.[1] ??
      (i === 1 ? savedToday?.[code]?.[0] : undefined) ??
      sectorPrices.get(dates[i])?.get(code) ?? archived[i].closes.get(code) : undefined;
  const normalSession = krxCloseTime(date) === "15:30";
  // The scheduled capture keeps verified closes and fills more of the universe on retries.
  const candidates = normalSession ? [...(savedPairs ? securities : industry).keys()].filter(code =>
    !positive(savedClose(code, 0)) || (previous && krxCloseTime(previous) === "15:30" && !positive(savedClose(code, 1)))) : [];
  const naver = await naverCloses(date, candidates, dates.length, Boolean(savedPairs));
  const naverObservedAt = naver.size ? new Date().toISOString() : undefined;
  const historicalClose = (code: string, i: number) =>
    savedClose(code, i) ?? naver.get(code)?.get(dates[i])?.close ?? undefined;
  const lastOrdinary = previousOrdinarySession(date);
  for (const stock of securities.values()) {
    if (!normalSession) break;
    const row = radarRows.get(stock.code), latest = official[0].rows.get(stock.code);
    stock.close = historicalClose(stock.code, 0);
    let history = radarHistory(snapshot, stock.code, date);
    if (exactRadar && (row?.close !== stock.close || snapshot?.series[stock.code]?.adjustedFrom === date)) history = [];
    // If the archive and a verified radar series disagree on the overlap, discard the splice.
    for (let i = dates.length - 1; i >= 1; i--) {
      if (krxCloseTime(dates[i]) !== "15:30") continue;
      const close = historicalClose(stock.code, i);
      const at = history.findIndex(point => point.date === dates[i]);
      if (at >= 0) {
        const adjusted = snapshot?.series[stock.code]?.adjustedFrom;
        if (close != null && history[at].close !== close && (!adjusted || dates[i] >= adjusted)) history = history.slice(at + 1);
        else continue;
      }
      if (!positive(close)) continue;
      const prior = history.at(-1);
      if (prior && dates[i] <= prior.date) continue;
      const naverPoint = naver.get(stock.code)?.get(dates[i]);
      const reference = official[i]?.rows.get(stock.code)?.reference ?? (naverPoint?.close === close ? naverPoint?.reference : undefined);
      if (prior && (previousOrdinarySession(dates[i]) !== prior.date || (reference != null && reference !== prior.close) ||
          Math.abs(close / prior.close - 1) > 0.301)) history = [];
      history.push({ date: dates[i], close });
    }
    stock.previous = previous && krxCloseTime(previous) === "15:30" ?
      historicalClose(stock.code, 1) ?? (history.at(-1)?.date === previous ? history.at(-1)?.close : undefined) : undefined;
    const naverPoint = naver.get(stock.code)?.get(date);
    const savedPair = savedToday?.[stock.code];
    stock.reference = latest?.reference ?? (naverPoint?.close === stock.close ? naverPoint?.reference : undefined) ??
      (savedPair?.[1] === stock.close ? savedPair?.[0] : undefined) ??
      (exactRadar && snapshot?.series[stock.code]?.adjustedFrom === date ? NaN : undefined);
    // Require continuity when appending days to the established radar history.
    if (history.at(-1)?.date === lastOrdinary) stock.history = history.map(point => point.close);
    Object.assign(stock, closingTurnovers(stock.code, stock.close, trades));
  }
  const verified = [...securities.values()].filter(stock => positive(stock.close)).length;
  const confirmedTurnover = [...securities.values()].filter(stock => positive(stock.turnover)).length;
  const turnoverCount = [...securities.values()].filter(stock => positive(stock.turnover) && (stock.priorTurnovers?.length ?? 0) >= 2).length;
  const sources: SourceStatus[] = [
    { name: "KRX 정규장 종가", href: "/market-live", date: verified ? date : null, state: verified ? "used" : "missing",
      observedAt: naverObservedAt ?? (official[0].markets ? official[0].fetchedAt : undefined) ??
        archived[0].observedAt ?? (exactRadar ? snapshot?.fetchedAt : undefined) ??
        (capsDay?.asOf === date ? capsDay.fetchedAt : returnsDay?.asOf === date ? returnsDay.fetchedAt : undefined),
      detail: !normalSession ? "특별 운영일로 15:30 종가 결측" : verified ?
        `${verified.toLocaleString("ko-KR")} / ${securities.size.toLocaleString("ko-KR")}종목 종가 확인${naver.size ? ` · 네이버 KRX 일봉으로 ${naver.size}종목 이력 보완` : ""}` : "해당 거래일 15:30 종가를 확인하지 못했습니다." },
    { name: "신고가·신저가 레이더", href: "/stock-radar", date: snapshot?.asOf ?? null, observedAt: snapshot?.fetchedAt,
      state: exactRadar ? "used" : snapshot ? "context" : "missing", detail: exactRadar ? "당일 종가와 검증된 과거 이력" :
        snapshot ? "검증된 과거 이력과 종목 목록에 사용" : "검증된 저장 자료 없음" },
    { name: "KRX 정규장 거래대금", href: "/market-live", date: captures[0]?.date ?? null, observedAt: captures[0]?.collectedAt,
      state: turnoverCount ? "used" : confirmedTurnover ? "context" : "missing", detail: confirmedTurnover ?
        `당일 15:30 확정 ${confirmedTurnover.toLocaleString("ko-KR")}종목 · 과거 거래대금과 비교 가능 ${turnoverCount.toLocaleString("ko-KR")}종목`
        : "15:30 종가·누적 거래량과 일치하는 당일 거래대금 확인 대기" },
  ];
  return { stocks: [...securities.values()], previous, dates, sources, verified };
}
