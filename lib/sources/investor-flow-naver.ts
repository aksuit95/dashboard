import fs from "node:fs/promises";
import path from "node:path";
import { minerviniUniverses, type MinerviniUniverse } from "@/config/minervini";
import { localDate } from "@/lib/market/market-hours";
import { marketCapFromNaverListedShares } from "@/lib/stock-radar/krx";
import { readMarketCaps } from "@/lib/valuation/market-caps";
import type { EquityFlow, FlowStock, InvestorBoard } from "./investor-flow";
import { fetchKrxDailyCloses } from "./krx-daily-prices";
import { fetchIndexMembers } from "./minervini";
import { fetchNaverCashIndex } from "./naver-cash-index";
import { fetchNaverKrxStockBatch } from "./naver-market-live";
import { fetchNaverSectorIndex } from "./sector-index";

const marketNames = { kospi200: "KOSPI", kosdaq150: "KOSDAQ" } as const;

async function datedMembers(universe: MinerviniUniverse, asOf: string, now: Date): Promise<{ code: string; name?: string }[]> {
  const directory = universe === "kospi200" ? "data" : "data/short-selling-kosdaq150";
  const archive = await fs.readFile(path.join(directory, "constituents.json"), "utf8")
    .then(text => JSON.parse(text) as {
      schema_version: string; universe: string; is_sample: boolean; membership_basis: string;
      rows: { date: string; codes: string[] }[];
    }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
  const spec = minerviniUniverses[universe];
  const codes = archive?.schema_version === "short-selling.krx-close.v1" && archive.universe === universe &&
    archive.is_sample === false && archive.membership_basis === "point_in_time" && Array.isArray(archive.rows)
    ? archive.rows.find(row => row.date === asOf)?.codes : undefined;
  if (Array.isArray(codes) && codes.length >= spec.minSize && codes.length <= spec.maxSize &&
      new Set(codes).size === codes.length && codes.every(code => /^[0-9A-Z]{6}$/.test(code))) {
    return codes.map(code => ({ code }));
  }
  if (asOf === localDate(now.getTime())) return fetchIndexMembers(universe);
  throw new Error(`${asOf} ${spec.name} 기준일 구성종목 자료 없음`);
}

async function memberCloses(universe: MinerviniUniverse, asOf: string, now: Date): Promise<FlowStock[]> {
  const market = marketNames[universe];
  const [members, snapshot] = await Promise.all([datedMembers(universe, asOf, now), readMarketCaps().catch(() => null)]);
  const saved = snapshot?.asOf === asOf ? snapshot : null;
  const stocks: FlowStock[] = [];
  for (let start = 0; start < members.length; start += 20) {
    const batch = members.slice(start, start + 20);
    const priced = await Promise.all(batch.map(async ({ code, name }) => {
      const price = (await fetchKrxDailyCloses(code, asOf, fetch, 1)).at(-1)?.close;
      if (price == null) throw new Error(`${asOf} ${code} 네이버 KRX 정규장 종가 없음`);
      const listing = saved?.securities?.[code];
      const marketCap = listing?.market === market && saved?.closes[code] === price ? saved.values[code] : null;
      return { code, name: name ?? (listing?.market === market ? listing.name : undefined), price, marketCap };
    }));
    const needed = priced.filter(stock => stock.marketCap == null || !stock.name);
    const quotes = needed.length ? await fetchNaverKrxStockBatch(needed.map(stock => stock.code)) : {};
    for (const stock of priced) {
      const quote = quotes[stock.code] as { stockName?: string } | undefined;
      const name = stock.name ?? quote?.stockName;
      const marketCap = stock.marketCap ?? marketCapFromNaverListedShares(quote, { ...stock, market, close: stock.price }, asOf);
      if (!name || marketCap == null) throw new Error(`${asOf} ${stock.code} KRX 기준 시총·종목명 확인 실패`);
      stocks.push({ ...stock, name, marketCap, points: [], error: null });
    }
  }
  return stocks.sort((a, b) => b.marketCap - a.marketCap);
}

export async function collectNaverInvestorEquity(universe: MinerviniUniverse, view: InvestorBoard["view"], asOf: string, now: Date): Promise<EquityFlow> {
  const start = new Date(`${asOf}T00:00:00Z`);
  start.setUTCFullYear(start.getUTCFullYear() - 1);
  const [prices, stocks] = view === "index"
    ? await Promise.all([
      fetchNaverCashIndex(marketNames[universe], start.toISOString().slice(0, 10), asOf)
        .then(rows => rows.map(row => ({ date: row.date, value: row.close }))),
      Promise.resolve([]),
    ])
    : await Promise.all([
      fetchNaverSectorIndex(universe, asOf).then(rows => Object.entries(rows).map(([date, row]) => ({ date, value: row.close }))),
      memberCloses(universe, asOf, now),
    ]);
  prices.sort((a, b) => a.date.localeCompare(b.date));
  return { sessions: prices.map(row => row.date), prices, points: [], stocks, memberCount: stocks.length, collectedCount: 0, error: null };
}
