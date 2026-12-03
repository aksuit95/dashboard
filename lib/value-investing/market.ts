import { valueUniverse } from "@/config/value-investing";
import { krxCloseTime } from "@/config/market-calendar";
import { readIndexBars } from "@/lib/sources/index-bars";
import { fetchKrxDailyCloses } from "@/lib/sources/krx-daily-prices";
import { requestKrxOpenApi } from "@/lib/sources/krx-openapi";
import { fetchNaverKrxStockBatch } from "@/lib/sources/naver-market-live";
import { marketCapFromNaverListedShares, parseRadarQuotes, parseRadarSecurities } from "@/lib/stock-radar/krx";
import type { ValueBoard, ValueCompany, ValuePublication, ValueQuote, ValueReport } from "./model";

const services = {
  KOSPI: { master: "sto/stk_isu_base_info", quotes: "sto/stk_bydd_trd" },
  KOSDAQ: { master: "sto/ksq_isu_base_info", quotes: "sto/ksq_bydd_trd" },
} as const;
const markets = ["KOSPI", "KOSDAQ"] as const;
const day = 86_400_000;

export async function collectCompanies(asOf: string, previous: ValueBoard | null): Promise<ValueCompany[]> {
  try {
    const master = (await Promise.all(markets.map(async market => parseRadarSecurities(
      await requestKrxOpenApi(services[market].master, asOf.replaceAll("-", "")), market, asOf,
    )))).flat();
    const listed = new Map(master.map(security => [security.code, security]));
    return valueUniverse.flatMap(item => {
      const security = listed.get(item.code);
      return security ? [{ ...security, sector: item.sector }] : [];
    });
  } catch (error) {
    if (previous) {
      const covered = new Map(valueUniverse.map(item => [item.code, item.sector]));
      return previous.stocks.flatMap(({ company }) => {
        const sector = covered.get(company.code);
        return sector ? [{ ...company, sector }] : [];
      });
    }
    throw error;
  }
}

export function valuationPeriodEnds(reports: ValueReport[]) {
  const selected = (["CFS", "OFS"] as const).flatMap(scope => {
    const sorted = reports.filter(r => r.scope === scope).sort((a, b) => b.end.localeCompare(a.end));
    return [sorted[0], sorted.find(r => r.quarter === 4)].filter((r): r is ValueReport => r != null);
  });
  return [...new Set(selected.flatMap(({ end, year }) => [end, String(year - 1) + end.slice(4)]))].sort();
}

export async function createValueMarketCollector(asOf: string, companies: ValueCompany[] = []) {
  const calendar = await readIndexBars().catch(() => null);
  const dates = calendar?.markets.kospi.map(bar => bar.date) ?? [];
  const latestRegular = krxCloseTime(asOf) === "15:30";
  const through = latestRegular ? asOf : dates.filter(date => date < asOf).at(-1);
  const pending = new Map<string, Promise<{ quotes: ReturnType<typeof parseRadarQuotes>; fetchedAt: string } | null>>();
  function load(market: ValueCompany["market"], date: string) {
    const key = market + date;
    const active = pending.get(key);
    if (active) return active;
    const work = requestKrxOpenApi(services[market].quotes, date.replaceAll("-", ""))
      .then(rows => ({ quotes: parseRadarQuotes(rows, market, date), fetchedAt: new Date().toISOString() }))
      .catch(() => null);
    pending.set(key, work);
    return work;
  }
  const currentFallback = new Map<string, unknown>();
  if (latestRegular && companies.length) {
    const missing = (await Promise.all(markets.map(async market => {
      const members = companies.filter(company => company.market === market);
      if (!members.length) return [];
      const official = await load(market, asOf);
      return members.filter(company => !official?.quotes[company.code]).map(company => company.code);
    }))).flat();
    for (let offset = 0; offset < missing.length; offset += 100) {
      const codes = missing.slice(offset, offset + 100);
      const batch = await fetchNaverKrxStockBatch(codes).catch(() => ({}));
      for (const [code, row] of Object.entries(batch)) currentFallback.set(code, row);
    }
  }
  return async (company: ValueCompany, reports: ValueReport[], previous: ValuePublication | null) => {
    const ends = valuationPeriodEnds(reports).filter(end => end >= company.listedOn);
    const targets = ends.map(end => {
      const date = dates.filter(value => value <= end).at(-1);
      return { end, date: date && date <= asOf && date >= company.listedOn && Date.parse(end) - Date.parse(date) <= 7 * day ? date : null };
    });
    const saved = previous?.market?.date === asOf ? previous.market : null;
    const requested = targets.flatMap(({ end, date }) => previous?.periodQuotes[end] || !date ? [] : [date]);
    if (latestRegular && !saved) requested.push(asOf);
    const reference = new Map<string, number | null>();
    if (through && requested.length) {
      const earliest = requested.sort()[0];
      const count = Math.max(1, Math.ceil((Date.parse(through) - Date.parse(earliest)) / day * .75) + 10);
      try {
        for (const item of await fetchKrxDailyCloses(company.code, through, fetch, count)) reference.set(item.date, item.close);
      } catch { /* A quote remains missing without the explicit KRX regular-close cross-check. */ }
    }
    async function quote(date: string | null): Promise<ValueQuote | null> {
      if (!date || krxCloseTime(date) !== "15:30" || !reference.get(date)) return null;
      const sourced = await load(company.market, date);
      const value = sourced?.quotes[company.code];
      if (!sourced || !value || value.volume <= 0 || value.close !== reference.get(date)) return null;
      return { date, close: value.close, shares: value.shares, marketCap: value.close * value.shares,
        exchange: "KRX", priceTime: "15:30 KST", source: "KRX_OPEN_API", fetchedAt: sourced.fetchedAt };
    }
    function sameSessionBackup(): ValueQuote | null {
      const fallback = currentFallback.get(company.code);
      const close = reference.get(asOf);
      if (!fallback || !close) return null;
      const marketCap = marketCapFromNaverListedShares(fallback, { code: company.code, market: company.market, close }, asOf);
      const shares = marketCap == null ? null : marketCap / close;
      if (marketCap == null || shares == null || !Number.isSafeInteger(shares) || shares <= 0) return null;
      return { date: asOf, close, shares, marketCap, exchange: "KRX", priceTime: "15:30 KST",
        source: "NAVER_KRX_CLOSE", fetchedAt: new Date().toISOString() };
    }
    const market = saved ?? await quote(asOf) ?? sameSessionBackup();
    const periodQuotes = Object.fromEntries(await Promise.all(targets.map(async ({ end, date }) =>
      [end, previous?.periodQuotes[end] ?? await quote(date)] as const)));
    return { market, periodQuotes };
  };
}
