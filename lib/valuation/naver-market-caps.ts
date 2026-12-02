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

async function liveSecurities(): Promise<Security[]> {
  const groups = await Promise.all(markets.map(async market => {
    const members = new Map<string, Security>();
    for await (const page of readNaverMarketPages(market)) {
      for (const row of page) {
        if (row.stockEndType !== "stock" || row.stockExchangeType?.name !== market || typeof row.itemCode !== "string" ||
            !codePattern.test(row.itemCode) || typeof row.stockName !== "string" || !row.stockName) continue;
        members.set(row.itemCode, { code: row.itemCode, name: row.stockName, market });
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
  if (quote?.itemCode !== security.code || quote.stockEndType !== "stock" || quote.stockExchangeType !== security.market || quote.marketStatus !== "CLOSE" ||
      quote.currencyType !== "KRW" || typeof timestamp !== "string" || !timestamp.startsWith(date + "T") ||
      !timestamp.endsWith("+09:00") || !(Date.parse(timestamp) >= Date.parse(date + "T" + marketCapCloseTime(date).slice(0, 5) + ":00+09:00"))) return null;
  const close = positive(quote.currentPrice), shares = positive(quote.countOfListedStock), cap = positive(quote.marketValue);
  return close && shares && cap === close * shares ? shares : null;
}

export async function fetchNaverValuationMarketCaps(asOf: string, dated = false): Promise<ValuationMarketCaps> {
  const members = await (dated ? datedSecurities(asOf) : liveSecurities());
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
        const quotes = await fetchNaverKrxStockBatch(batch.map(row => row.code));
        for (const security of batch) security.shares = listedShares(quotes[security.code], security, asOf) ?? undefined;
      }));
    }
  }
  // A bulk quote can carry a later session's price even in the domestic KRX group.
  // Only use the quote to validate same-date shares; take the regular close from the daily feed.
  for (let i = 0; i < members.length; i += 24) {
    await Promise.all(members.slice(i, i + 24).map(async security => {
      if (security.shares == null) { save(security, null); return; }
      const close = (await fetchKrxDailyCloses(security.code, asOf, fetch, 1).catch(() => [])).at(-1)?.close;
      const cap = close == null ? null : close * security.shares;
      save(security, close != null && Number.isSafeInteger(cap) ? { close, cap: cap! } : null);
    }));
  }
  for (const market of markets) {
    const marketMembers = members.filter(row => row.market === market);
    const verified = marketMembers.filter(row => values[row.code] !== null).length;
    if (verified < Math.ceil(marketMembers.length * 0.99)) {
      throw new Error(`${asOf} ${market} 네이버 KRX 종가·상장주식수 확인 부족 (${verified}/${marketMembers.length})`);
    }
  }
  return validateMarketCaps({ version: 1, source: "NAVER_KRX_CLOSE", asOf, fetchedAt: new Date().toISOString(),
    exchange: "KRX", priceTime: marketCapCloseTime(asOf), priceBasis: "KRX_REGULAR_CLOSE", values, closes, securities });
}
