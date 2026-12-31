import { fetchKrxDailyCloses } from "@/lib/sources/krx-daily-prices";
import { requestKrxOpenApi } from "@/lib/sources/krx-openapi";
import { fetchNaverKrxStockBatch } from "@/lib/sources/naver-market-live";
import { readNaverMarketPages } from "@/lib/sources/naver-sector-data";
import { marketCapCloseTime, validateMarketCaps, type ValuationMarketCaps } from "./market-caps";

type Security = { code: string; name: string; market: "KOSPI" | "KOSDAQ"; shares?: number };
type Row = Record<string, unknown>;
const markets = ["KOSPI", "KOSDAQ"] as const;
const codePattern = /^[0-9A-Z]{6}$/;
const integer = (value: unknown) => typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : value;

function positive(value: unknown): number | null {
  const n = integer(value);
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
}

async function liveSecurities(date: string): Promise<Security[]> {
  const groups = await Promise.all(markets.map(async market => {
    const members = new Map<string, Security>();
    for await (const page of readNaverMarketPages(market)) {
      for (const row of page) {
        if (row.stockEndType !== "stock" || row.stockExchangeType?.name !== market || typeof row.itemCode !== "string" ||
            !codePattern.test(row.itemCode) || typeof row.stockName !== "string" || !row.stockName) continue;
        if (members.has(row.itemCode)) throw new Error(market + " 시총 순위 페이지 종목 중복 " + row.itemCode);
        const exchange = row.stockExchangeType;
        const stamp = row.localTradedAt;
        const price = positive(row.closePriceRaw), cap = positive(row.marketValueRaw);
        const shares = exchange.zoneId === "Asia/Seoul" && exchange.code === (market === "KOSPI" ? "KS" : "KQ") &&
          typeof stamp === "string" && stamp.startsWith(date + "T") && stamp.endsWith("+09:00") &&
          Date.parse(stamp) >= Date.parse(date + "T" + marketCapCloseTime(date).slice(0, 5) + ":00+09:00") &&
          price && cap ? positive(cap / price) : null;
        members.set(row.itemCode, { code: row.itemCode, name: row.stockName, market, shares: shares ?? undefined });
      }
    }
    return [...members.values()];
  }));
  return groups.flat();
}

async function datedSecurities(asOf: string): Promise<Security[]> {
  const groups = await Promise.all(markets.map(async market => {
    const service = market === "KOSPI" ? "sto/stk_bydd_trd" : "sto/ksq_bydd_trd";
    const rows = await requestKrxOpenApi(service, asOf.replaceAll("-", ""));
    return rows.map(row => {
      const shares = positive(row.LIST_SHRS);
      if (row.MKT_NM !== market || typeof row.ISU_CD !== "string" || !codePattern.test(row.ISU_CD) ||
          typeof row.ISU_NM !== "string" || !row.ISU_NM || !shares) throw new Error("KRX 기준일 상장주식수 확인 실패");
      return { code: row.ISU_CD, name: row.ISU_NM, market, shares };
    });
  }));
  return groups.flat();
}

function listedShares(row: unknown, security: Security, date: string): number | null {
  const quote = row as Row | null;
  const timestamp = quote?.localTradedAt;
  if (quote?.itemCode !== security.code || quote.stockEndType !== "stock" || quote.stockExchangeType !== security.market ||
      quote.currencyType !== "KRW" || typeof timestamp !== "string" || !timestamp.startsWith(date + "T") ||
      !timestamp.endsWith("+09:00") || !(Date.parse(timestamp) >= Date.parse(date + "T" + marketCapCloseTime(date).slice(0, 5) + ":00+09:00"))) return null;
  // The session flag may describe after-hours trading. Only use this dated quote for shares.
  const close = positive(quote.currentPrice), shares = positive(quote.countOfListedStock), cap = positive(quote.marketValue);
  return close && shares && cap === close * shares ? shares : null;
}

export async function fetchNaverValuationMarketCaps(asOf: string, dated = false): Promise<ValuationMarketCaps> {
  const members = await (dated ? datedSecurities(asOf) : liveSecurities(asOf).catch(async error => {
    console.warn("네이버 시총 목록 재조회", (error as Error).message);
    return liveSecurities(asOf);
  }));
  if (markets.some(market => members.filter(row => row.market === market).length < 500) ||
      new Set(members.map(row => row.code)).size !== members.length) throw new Error("KRX 시총 시장별 종목 목록 부족·중복");
  const values: ValuationMarketCaps["values"] = {};
  const closes: ValuationMarketCaps["closes"] = {};
  const securities: NonNullable<ValuationMarketCaps["securities"]> = {};
  const save = (security: Security, result: { close: number; cap: number } | null) => {
    const { code, market, name } = security;
    securities[code] = { market, name };
    values[code] = result?.cap ?? null;
    closes[code] = result?.close ?? null;
  };
  if (!dated) {
    for (let i = 0; i < members.length; i += 400) {
      const chunk = members.slice(i, i + 400);
      await Promise.all(Array.from({ length: Math.ceil(chunk.length / 100) }, async (_, index) => {
        const batch = chunk.slice(index * 100, (index + 1) * 100);
        const quotes = await fetchNaverKrxStockBatch(batch.map(row => row.code)).catch(() => {
          console.warn("네이버 KRX 일괄 조회 실패 · 시총 목록 대조", batch[0].code);
          return {} as Record<string, unknown>;
        });
        for (const security of batch) {
          const shares = listedShares(quotes[security.code], security, asOf);
          if (shares && security.shares && security.shares !== shares) security.shares = undefined;
          else if (shares) security.shares = shares;
        }
      }));
    }
  }
  // A bulk quote can carry a later session's price even in the domestic KRX group.
  // Only use the quote to validate same-date shares; take the regular close from the daily feed.
  for (let i = 0; i < members.length; i += 24) {
    await Promise.all(members.slice(i, i + 24).map(async security => {
      if (security.shares == null) { save(security, null); return; }
      const bar = (await fetchKrxDailyCloses(security.code, asOf, fetch, 1).catch(() => [])).at(-1);
      const close = bar?.date === asOf ? bar.close : null;
      const cap = close == null ? null : close * security.shares;
      save(security, close != null && Number.isSafeInteger(cap) ? { close, cap: cap! } : null);
    }));
  }
  // Retry only missing securities with listed shares for this exact KRX session.
  if (!dated && members.some(row => closes[row.code] === null)) {
    for (const market of markets) {
      const missing = members.filter(row => row.market === market && closes[row.code] === null);
      if (!missing.length) continue;
      const service = market === "KOSPI" ? "sto/stk_bydd_trd" : "sto/ksq_bydd_trd";
      const rows = await requestKrxOpenApi(service, asOf.replaceAll("-", "")).catch(() => []);
      const byCode = new Map(rows.filter(row => row.MKT_NM === market).map(row => [row.ISU_CD, row]));
      for (const security of missing) {
        const row = byCode.get(security.code);
        const shares = positive(row?.LIST_SHRS), close = positive(row?.TDD_CLSPRC), cap = positive(row?.MKTCAP);
        if (!shares || !close || !cap || shares * close !== cap) continue;
        const bar = (await fetchKrxDailyCloses(security.code, asOf, fetch, 1).catch(() => [])).at(-1);
        if (bar?.date === asOf && bar.close === close) save(security, { close, cap });
      }
    }
  }
  for (const market of markets) {
    const marketMembers = members.filter(row => row.market === market);
    const verified = marketMembers.filter(row => values[row.code] !== null).length;
    const shares = marketMembers.filter(row => row.shares != null).length;
    console.log(asOf, market, "전체", marketMembers.length, "상장주식수 확인", shares, "정규장 종가 확인", verified);
    if (verified < Math.ceil(marketMembers.length * 0.99)) {
      throw new Error(`${asOf} ${market} 네이버 KRX 종가·상장주식수 확인 부족 (${verified}/${marketMembers.length})`);
    }
  }
  return validateMarketCaps({ version: 1, source: "NAVER_KRX_CLOSE", asOf, fetchedAt: new Date().toISOString(),
    exchange: "KRX", priceTime: marketCapCloseTime(asOf), priceBasis: "KRX_REGULAR_CLOSE", values, closes, securities });
}
