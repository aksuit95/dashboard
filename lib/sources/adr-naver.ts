import { reviewedCloseSession as minerviniSession } from "@/lib/market/reviewed-close-session";
import { fetchKrxDailyCloses, type KrxDailyClose } from "@/lib/sources/krx-daily-prices";
import { fetchNaverKrxStockBatch } from "@/lib/sources/naver-market-live";
import { fetchValuationMarketCaps, readMarketCaps, type ValuationMarketCaps } from "@/lib/valuation/market-caps";
import fs from "node:fs/promises";
import { atomicJson } from "@/lib/atomic-json";
import { readStockReturns, type StockReturnsPublication } from "@/lib/stock-returns/publication";
import path from "node:path";

export type AdrDay = { date: string; advancers: number; decliners: number; unchanged: number; value: number | null };
export type AdrPublication = { version: 1; source: "NAVER_KRX_REGULAR"; asOf: string; fetchedAt: string; membershipAt: string; markets: Record<"KOSPI" | "KOSDAQ", { universeSize: number; days: AdrDay[] }> };
export const adrPath = path.join(process.cwd(), "data", "adr", "board.json");
const minimumStocks = { KOSPI: 500, KOSDAQ: 1000 };

/** Preserve older validated sessions only when the refreshed history overlaps them. */
export function mergeAdrHistory(previous: AdrDay[], fresh: AdrDay[], asOf: string): AdrDay[] {
  if (!fresh.length) throw new Error("ADR 이력 없음");
  const first = fresh[0].date;
  const overlaps = previous.some(day => day.date === first);
  const oldByDate = new Map(previous.map(day => [day.date, day]));
  const validated = overlaps ? fresh.map(day => day.value === null && oldByDate.get(day.date)?.value != null ? oldByDate.get(day.date)! : day) : fresh;
  const result = overlaps ? [...previous.filter(day => day.date < first), ...validated] : validated;
  const cutoff = new Date(`${asOf}T00:00:00Z`);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 5);
  return result.filter(day => day.date >= cutoff.toISOString().slice(0, 10));
}

export function calculateAdr(dates: string[], histories: KrxDailyClose[][]): AdrDay[] {
  const totals = dates.map(date => ({ date, advancers: 0, decliners: 0, unchanged: 0, value: null as number | null }));
  for (const history of histories) {
    const prices = new Map(history.map(p => [p.date, p.close]));
    for (let i = 1; i < dates.length; i++) {
      const current = prices.get(dates[i]), previous = prices.get(dates[i - 1]);
      if (current == null || previous == null) continue;
      if (current > previous) totals[i].advancers++;
      else if (current < previous) totals[i].decliners++;
      else totals[i].unchanged++;
    }
  }
  for (let i = 20; i < totals.length; i++) {
    const window = totals.slice(i - 19, i + 1);
    if (window.some(d => d.advancers + d.decliners + d.unchanged === 0)) continue;
    const up = window.reduce((n, d) => n + d.advancers, 0);
    const down = window.reduce((n, d) => n + d.decliners, 0);
    if (down > 0) totals[i].value = up / down * 100;
  }
  return totals.slice(1);
}

export async function listStocksOnce(market: "KOSPI" | "KOSDAQ", fetchImpl: typeof fetch): Promise<string[]> {
  const codes = new Set<string>();
  const seen = new Set<string>();
  async function pageAt(page: number) {
    const r = await fetchImpl(`https://m.stock.naver.com/api/stocks/marketValue/${market}?page=${page}&pageSize=100`, { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000), cache: "no-store" });
    if (!r.ok) throw new Error(`${market} 목록 HTTP ${r.status}`);
    const body = await r.json() as { stocks?: Record<string, unknown>[]; totalCount?: number };
    if (!Array.isArray(body.stocks) || !Number.isInteger(body.totalCount)) throw new Error(`${market} 목록 형식 오류`);
    return body as { stocks: Record<string, unknown>[]; totalCount: number };
  }
  const first = await pageAt(1);
  const total = first.totalCount;
  const pageCount = Math.ceil(total / 100);
  if (pageCount < 1 || pageCount > 50) throw new Error(`${market} 목록 페이지 초과`);
  const pages = [first];
  for (let start = 2; start <= pageCount; start += 8) {
    const numbers = Array.from({ length: Math.min(8, pageCount - start + 1) }, (_, i) => start + i);
    pages.push(...await Promise.all(numbers.map(pageAt)));
  }
  for (const [index, body] of pages.entries()) {
    const expected = Math.min(100, total - index * 100);
    if (body.totalCount !== total || body.stocks.length !== expected) {
      throw new Error(`${market} 목록 누락 · ${index + 1}쪽 ${body.stocks.length}/${expected}종목 · 전체 ${body.totalCount}/${total}`);
    }
    for (const row of body.stocks) {
      if (row.stockEndType !== "stock") continue;
      const venue = row.stockExchangeType as { name?: string } | undefined;
      if (venue?.name !== market || !/^[0-9A-Z]{6}$/.test(String(row.itemCode))) throw new Error(`${market} 종목 정보 오류`);
      const code = String(row.itemCode);
      if (seen.has(code)) throw new Error(`${market} 종목 중복 · ${index + 1}쪽 ${code}`);
      seen.add(code);
      // Trading suspensions are not active issues and must not enter breadth counts.
      if (row.tradableStatus === "tradable") codes.add(code);
    }
  }
  if (codes.size < minimumStocks[market]) throw new Error(`${market} 종목 수 부족`);
  return [...codes].sort();
}

async function listStocks(market: "KOSPI" | "KOSDAQ", fetchImpl: typeof fetch): Promise<string[]> {
  let last: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const first = await listStocksOnce(market, fetchImpl);
      const second = await listStocksOnce(market, fetchImpl);
      if (JSON.stringify(first) !== JSON.stringify(second)) throw new Error(`${market} 종목 목록 변경`);
      return first;
    }
    catch (error) { last = error; }
  }
  throw last;
}

export async function listStocksFromVerifiedMarketCaps(market: "KOSPI" | "KOSDAQ", asOf: string, snapshot: ValuationMarketCaps | null, fetchImpl: typeof fetch): Promise<string[]> {
  if (snapshot?.asOf !== asOf || !snapshot.securities) {
    throw new Error(`${asOf} KRX 웹 종목 목록 없음`);
  }
  const codes = Object.keys(snapshot.values);
  const securities = snapshot.securities;
  if (codes.length !== Object.keys(securities).length || codes.some(code => {
    const venue = securities[code]?.market;
    return venue !== "KOSPI" && venue !== "KOSDAQ";
  })) throw new Error(`${asOf} KRX 웹 종목 목록 검증 실패`);

  const members = codes.filter(code => securities[code].market === market);
  if (members.length < minimumStocks[market]) throw new Error(`${market} KRX 웹 종목 수 부족`);
  const active: string[] = [];
  const missing: string[] = [];
  let checked = 0;
  for (let start = 0; start < members.length; start += 400) {
    const chunk = members.slice(start, start + 400);
    const batches = Array.from({ length: Math.ceil(chunk.length / 100) }, (_, index) => chunk.slice(index * 100, (index + 1) * 100));
    const results = await Promise.all(batches.map(batch => fetchNaverKrxStockBatch(batch, fetchImpl)));
    for (const [index, quotes] of results.entries()) {
      for (const code of batches[index]) {
        const row = quotes[code] as Record<string, unknown> | undefined;
        if (row?.itemCode !== code || row.stockEndType !== "stock" || row.stockExchangeType !== market ||
            row.currencyType !== "KRW" || (row.tradableStatus !== "tradable" && row.tradableStatus !== "halt")) {
          missing.push(code);
          continue;
        }
        checked++;
        if (row.tradableStatus === "tradable") active.push(code);
      }
    }
  }
  if (checked < Math.ceil(members.length * 0.99) || active.length < minimumStocks[market]) {
    throw new Error(`${asOf} ${market} 네이버 KRX 거래 상태 확인 부족 (${checked}/${members.length})`);
  }
  if (missing.length) console.warn(`${asOf} ${market} 거래 상태 미확인 ${missing.length}종목 제외 · ${missing.join(", ")}`);
  console.log(`${asOf} ${market} 시총 목록과 네이버 거래 상태 확인 · 거래 가능 ${active.length}/${members.length}종목`);
  return active.sort();
}

async function collectStockLists(asOf: string, fetchImpl: typeof fetch) {
  const saved = await readMarketCaps().catch(() => null);
  let verified = saved?.asOf === asOf && saved.source === "KRX_WEB_VERIFIED" ? saved : null;
  const lists = { KOSPI: [] as string[], KOSDAQ: [] as string[] };
  for (const market of ["KOSPI", "KOSDAQ"] as const) {
    if (verified) {
      try {
        lists[market] = await listStocksFromVerifiedMarketCaps(market, asOf, verified, fetchImpl);
        continue;
      } catch (error) {
        console.warn(`${asOf} ${market} 검증된 KRX 목록 사용 보류 · ${(error as Error).message}`);
      }
    }
    try {
      lists[market] = await listStocks(market, fetchImpl);
    } catch (error) {
      if (verified) throw error;
      if (saved?.asOf === asOf && saved.source === "NAVER_KRX_CLOSE" && saved.securities) {
        try {
          lists[market] = await listStocksFromVerifiedMarketCaps(market, asOf, saved, fetchImpl);
          continue;
        } catch (fallbackError) {
          console.warn(market, "당일 시총 목록 거래 상태 대조 실패", (fallbackError as Error).message);
        }
      }
      console.warn(`${asOf} ${market} 네이버 순위 목록 검증 실패 · ${(error as Error).message} · KRX 웹 통계 재조회`);
      verified = await fetchValuationMarketCaps(asOf);
      lists[market] = await listStocksFromVerifiedMarketCaps(market, asOf, verified, fetchImpl);
    }
  }
  return lists;
}

async function loadHistory(code: string, asOf: string, count: number, fetchImpl: typeof fetch): Promise<KrxDailyClose[]> {
  const dir = path.join(process.cwd(), "tmp", "adr-naver", asOf, String(count));
  const file = path.join(dir, `${code}.json`);
  try {
    const cached = JSON.parse(await fs.readFile(file, "utf8")) as KrxDailyClose[];
    if (Array.isArray(cached) && cached.at(-1)?.date === asOf && cached.at(-1)?.close != null) return cached;
  } catch { /* collect this stock */ }
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const history = await fetchKrxDailyCloses(code, asOf, fetchImpl, count);
      await atomicJson(file, history, { trailingNewline: false });
      return history;
    } catch (error) { last = error; }
  }
  throw last;
}

export function appendAdrFromStockReturns(
  asOf: string,
  previous: AdrPublication,
  returns: StockReturnsPublication,
  lists: Record<"KOSPI" | "KOSDAQ", string[]>,
): AdrPublication["markets"] | null {
  if (returns.asOf !== asOf || returns.baseDates["1d"] !== previous.asOf) return null;
  const markets = {} as AdrPublication["markets"];
  for (const market of ["KOSPI", "KOSDAQ"] as const) {
    const key = market === "KOSPI" ? "kospi" : "kosdaq";
    const active = new Set(lists[market]);
    const day: AdrDay = { date: asOf, advancers: 0, decliners: 0, unchanged: 0, value: null };
    for (const row of returns.markets[key]) {
      const change = row.returns["1d"];
      if (!active.has(row.code) || change == null || !Number.isFinite(change)) continue;
      if (change > 0) day.advancers++;
      else if (change < 0) day.decliners++;
      else day.unchanged++;
    }
    const earlier = previous.markets[market].days;
    if (day.advancers + day.decliners + day.unchanged < active.size * 0.9 || !setLatestAdrValue(earlier, day)) return null;
    markets[market] = { universeSize: active.size, days: mergeAdrHistory(earlier, [...earlier, day], asOf) };
  }
  return markets;
}

function setLatestAdrValue(earlier: AdrDay[], latest: AdrDay) {
  const window = [...earlier.slice(-19), latest];
  const down = window.reduce((n, day) => n + day.decliners, 0);
  if (window.length !== 20 || window.some(day => day.advancers + day.decliners + day.unchanged === 0) || down === 0) return false;
  latest.value = window.reduce((n, day) => n + day.advancers, 0) / down * 100;
  return true;
}

export async function collectAdr(now = new Date(), fetchImpl: typeof fetch = fetch, options: { backfill5y?: boolean } = {}): Promise<AdrPublication> {
  const asOf = minerviniSession(now);
  const existing = await readAdr();
  if (existing?.asOf === asOf && !options.backfill5y) return existing;
  let lists: Awaited<ReturnType<typeof collectStockLists>> | undefined;
  if (existing && !options.backfill5y) {
    const returns = await readStockReturns().catch(error => {
      console.warn("ADR 등락률 저장 자료 확인 실패", (error as Error).message);
      return null;
    });
    if (returns?.asOf === asOf && returns.baseDates["1d"] === existing.asOf) {
      lists = await collectStockLists(asOf, fetchImpl);
      const markets = appendAdrFromStockReturns(asOf, existing, returns, lists);
      if (markets) {
        console.log(asOf, "검증된 KRX 일간 등락률로 ADR 증분 갱신");
        return { version: 1, source: "NAVER_KRX_REGULAR", asOf, fetchedAt: new Date().toISOString(), membershipAt: now.toISOString(), markets };
      }
      console.warn(asOf, "ADR 등락률 집계 범위 부족 · 네이버 정규장 일봉 재조회");
    }
  }
  const historyCount = options.backfill5y ? 1350 : 300;
  const reference = await fetchKrxDailyCloses("005930", asOf, fetchImpl, historyCount);
  const dates = reference.map(p => p.date);
  if (dates.length < 21) throw new Error("ADR 거래일 이력 부족");
  const incremental = !options.backfill5y && existing?.asOf === dates.at(-2);
  const markets = {} as AdrPublication["markets"];
  lists ??= await collectStockLists(asOf, fetchImpl);
  for (const market of ["KOSPI", "KOSDAQ"] as const) {
    const codes = lists[market];
    const histories: KrxDailyClose[][] = [];
    const concurrency = options.backfill5y ? 16 : 8;
    for (let i = 0; i < codes.length; i += concurrency) {
      const chunk = await Promise.all(codes.slice(i, i + concurrency).map(code => loadHistory(code, asOf, incremental ? 2 : historyCount, fetchImpl)));
      histories.push(...chunk);
      if ((i + concurrency) % (concurrency * 10) === 0) console.log(`${market} ${Math.min(i + concurrency, codes.length)}/${codes.length}`);
    }
    let days = calculateAdr(incremental ? dates.slice(-2) : dates, histories);
    if (incremental && existing) {
      const earlier = existing.markets[market].days;
      const latest = days.at(-1)!;
      setLatestAdrValue(earlier, latest);
      days = [...earlier, latest];
    }
    if (existing && !options.backfill5y) days = mergeAdrHistory(existing.markets[market].days, days, asOf);
    if (options.backfill5y) {
      const cutoff = new Date(`${asOf}T00:00:00Z`);
      cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 5);
      const start = cutoff.toISOString().slice(0, 10);
      days = days.filter(day => day.date >= start);
      const first = days.find(day => day.value != null);
      if (!first || Date.parse(`${first.date}T00:00:00Z`) - cutoff.getTime() > 14 * 86400000) throw new Error(`${market} 5년 ADR 이력 부족`);
    }
    const last = days.at(-1);
    if (!last || last.date !== asOf || last.advancers + last.decliners + last.unchanged < codes.length * 0.9 || last.value == null) throw new Error(`${market} ADR 최신 집계 누락`);
    markets[market] = { universeSize: codes.length, days };
  }
  return { version: 1, source: "NAVER_KRX_REGULAR", asOf, fetchedAt: new Date().toISOString(), membershipAt: now.toISOString(), markets };
}
export async function readAdr(): Promise<AdrPublication | null> {
  try {
    const data = JSON.parse(await fs.readFile(adrPath, "utf8")) as AdrPublication;
    if (data.version !== 1 || data.source !== "NAVER_KRX_REGULAR" || !/^\d{4}-\d{2}-\d{2}$/.test(data.asOf) || !Number.isFinite(Date.parse(data.fetchedAt)) || !["KOSPI", "KOSDAQ"].every(m => {
      const market = data.markets?.[m as "KOSPI" | "KOSDAQ"];
      return Number.isInteger(market?.universeSize) && market.universeSize > 0 && Array.isArray(market.days) && market.days.length >= 20 && market.days.at(-1)?.date === data.asOf && market.days.every((day, i, all) => /^\d{4}-\d{2}-\d{2}$/.test(day.date) && (i === 0 || all[i - 1].date < day.date) && [day.advancers, day.decliners, day.unchanged].every(n => Number.isInteger(n) && n >= 0) && (day.value === null || Number.isFinite(day.value) && day.value >= 0));
    })) throw new Error("ADR 저장 데이터 형식 오류");
    return data;
  } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
}
export async function exportAdr(options: { backfill5y?: boolean } = {}) {
  const result = await collectAdr(new Date(), fetch, options);
  await atomicJson(adrPath, result, { trailingNewline: false });
  return result;
}
