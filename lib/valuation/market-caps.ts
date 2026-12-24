import { deploymentReader } from "@/lib/deployment-reader";
import { fetchKrxDailyCloses } from "@/lib/sources/krx-daily-prices";
import path from "node:path";
import { krxCloseTimeKst } from "@/config/market-calendar";
import { createInvestorKrxWebQuery } from "@/lib/sources/investor-flow-krx-web";
import { readJsonPublication } from "@/lib/read-json-publication";
type Row = Record<string, unknown>;
type Query = (bld: string, params: Record<string, string>) => Promise<Row>;
export type ValuationMarketCaps = {
  version: 1; source: "KRX_WEB_VERIFIED" | "NAVER_KRX_CLOSE"; asOf: string; fetchedAt: string; exchange: "KRX"; priceTime: "15:30 KST" | "16:30 KST";
  priceBasis: "KRX_REGULAR_CLOSE"; values: Record<string, number | null>; closes: Record<string, number | null>;
  securities?: Record<string, { name: string; market: "KOSPI" | "KOSDAQ" }>;
};
export const marketCapsPath = path.join(process.cwd(), "data", "valuation", "market-caps.json");
export const marketCapCloseTime = krxCloseTimeKst;
export function validateMarketCaps(value: unknown): ValuationMarketCaps {
  const p = value as ValuationMarketCaps;
  if (p?.version !== 1 || (p.source !== "KRX_WEB_VERIFIED" && p.source !== "NAVER_KRX_CLOSE") || p.exchange !== "KRX" || p.priceTime !== marketCapCloseTime(p.asOf) || p.priceBasis !== "KRX_REGULAR_CLOSE" || !/^\d{4}-\d{2}-\d{2}$/.test(p.asOf) || !Number.isFinite(Date.parse(p.fetchedAt)) || !p.values || !p.closes || Object.keys(p.values).length < 10 || Object.keys(p.values).length !== Object.keys(p.closes).length) throw new Error("KRX 시총 파일 형식 오류");
  for (const [code, cap] of Object.entries(p.values)) {
    const close = p.closes[code];
    if (!/^[0-9A-Z]{6}$/.test(code) || !Object.hasOwn(p.closes, code) || !(cap === null && close === null) && (!Number.isSafeInteger(cap) || cap! <= 0 || !Number.isSafeInteger(close) || close! <= 0)) throw new Error("KRX 시총 종목 검증 오류");
  }
  if (Object.values(p.values).filter(v => v !== null).length < 10 || Object.values(p.values).filter(v => v === null).length > Math.max(2, Math.floor(Object.keys(p.values).length * 0.01))) throw new Error("KRX 시총 유효 자료 부족");
  return p;
}
const deployedCaps = deploymentReader(() => readJsonPublication(marketCapsPath, validateMarketCaps));
export async function readMarketCaps(file = marketCapsPath): Promise<ValuationMarketCaps | null> {
  return file === marketCapsPath ? deployedCaps() : readJsonPublication(file, validateMarketCaps);
}
export async function fetchCloseBatchCaps(asOf: string) {
  return fetchValuationMarketCaps(asOf, undefined, new Date(), async (code, date) => {
    const bar = (await fetchKrxDailyCloses(code, date, fetch, 1)).at(-1);
    return bar?.date === date ? bar.close : null;
  });
}

export async function fetchValuationMarketCaps(asOf: string, query: Query = createInvestorKrxWebQuery(undefined, undefined, { allowInvalidRows: true }), now = new Date(), repairClose?: (code: string, date: string) => Promise<number | null>): Promise<ValuationMarketCaps> {
  const values: ValuationMarketCaps["values"] = {}, closes: ValuationMarketCaps["closes"] = {};
  const securities: NonNullable<ValuationMarketCaps["securities"]> = {};
  const pending: { code: string; shares: number; close: number }[] = [];
  for (const market of ["STK", "KSQ"]) {
    const payload = await query("MDCSTAT01501", { trdDd: asOf.replaceAll("-", ""), mktId: market });
    if (!Array.isArray(payload.OutBlock_1) || payload.OutBlock_1.length < 10) throw new Error("KRX 시장별 시총 누락");
    for (const row of payload.OutBlock_1 as Row[]) {
      const code = String(row.ISU_SRT_CD ?? ""), parse = (v: unknown) => Number(String(v ?? "").replaceAll(",", ""));
      const close = parse(row.TDD_CLSPRC), cap = parse(row.MKTCAP), shares = parse(row.LIST_SHRS);
      if (!/^[0-9A-Z]{6}$/.test(code) || row.MKT_ID !== market || Object.hasOwn(values, code)) throw new Error("KRX 시총 종목·시장 검증 오류");
      const valid = [close, cap, shares].every(Number.isSafeInteger) && close > 0 && cap > 0 && shares > 0 && close * shares === cap;
      if (!valid && Number.isSafeInteger(shares) && shares > 0) pending.push({ code, shares, close });
      values[code] = valid ? cap : null; closes[code] = valid ? close : null;
      if (typeof row.ISU_ABBRV === "string" && row.ISU_ABBRV.trim()) securities[code] = { name: row.ISU_ABBRV.trim(), market: market === "STK" ? "KOSPI" : "KOSDAQ" };
    }
  }
  if (repairClose && pending.length) {
    let repaired = 0;
    for (let i = 0; i < pending.length; i += 16) {
      await Promise.all(pending.slice(i, i + 16).map(async ({ code, shares, close }) => {
        const daily = await repairClose(code, asOf).catch(() => null);
        if (!daily || daily <= 0 || !Number.isSafeInteger(daily) || !Number.isSafeInteger(daily * shares)) return;
        if (close > 0 && daily !== close) return;
        values[code] = daily * shares;
        closes[code] = daily;
        repaired++;
      }));
    }
    console.log(asOf, "KRX 웹 상장주식수 × 네이버 KRX 정규장 종가 복구", repaired, "/", pending.length);
  }
  return validateMarketCaps({ version: 1, source: "KRX_WEB_VERIFIED", asOf, fetchedAt: now.toISOString(), exchange: "KRX", priceTime: marketCapCloseTime(asOf), priceBasis: "KRX_REGULAR_CLOSE", values, closes, securities });
}
