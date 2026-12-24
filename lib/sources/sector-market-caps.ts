import { deploymentReader } from "@/lib/deployment-reader";
import fs from "node:fs/promises";
import path from "node:path";
import { krxCloseTime } from "@/config/market-calendar";
import type { MarketLiveArchiveResponse } from "@/lib/market/market-live-archive";
import { krxClient } from "@/lib/sources/krx-client";
import { readSectorPublication } from "@/lib/sources/sector-publication";
import { atomicJson } from "@/lib/atomic-json";
import { readMarketCaps } from "@/lib/valuation/market-caps";
import { collectNaverSectorCaps } from "@/lib/sources/naver-sector-data";

type CapRow = { close: number; cap: number };
type CapSource = "KRX_WEB" | "NAVER_KRX_CLOSE";
type Publication = { version: 2; exchange: "KRX"; priceBasis: "KRX_REGULAR_CLOSE"; priceTime: SectorCapPriceTime; priceTimeByDate?: Record<string, SectorCapPriceTime>; sourceByDate?: Record<string, CapSource>; fetchedAt: string; dates: Record<string, Record<string, CapRow>> };
type SectorCapPriceTime = `${ReturnType<typeof krxCloseTime>} KST`;
const closeTimeFor = (date: string): SectorCapPriceTime => `${krxCloseTime(date)} KST`;
export const sectorCapsPath = path.join(process.cwd(), "data", "sectors", "market-caps.json");
export function parseSectorCaps(payload: unknown, market: "STK" | "KSQ"): Record<string, CapRow> {
  const rows = (payload as { OutBlock_1?: Record<string, unknown>[] })?.OutBlock_1;
  if (!Array.isArray(rows) || rows.length < 10) throw new Error("KRX 시장별 시총 자료 부족");
  const result: Record<string, CapRow> = {};
  for (const row of rows) {
    const code = String(row.ISU_SRT_CD ?? "");
    if (!/^[0-9A-Z]{6}$/.test(code) || row.MKT_ID !== market || Object.hasOwn(result, code)) throw new Error("KRX 시총 종목·시장 오류");
    const num = (value: unknown) => { const s = String(value ?? "").replaceAll(",", ""); return /^\d+$/.test(s) ? Number(s) : NaN; };
    const close = num(row.TDD_CLSPRC), cap = num(row.MKTCAP), shares = num(row.LIST_SHRS);
    if ([close, cap, shares].every(Number.isSafeInteger) && close > 0 && cap > 0 && shares > 0 && close * shares === cap) result[code] = { close, cap };
  }
  if (Object.keys(result).length < 10) throw new Error("KRX 시총 유효 종목 부족");
  return result;
}
export async function readSectorCaps(): Promise<Publication | null> {
  try {
    const p = JSON.parse(await fs.readFile(sectorCapsPath, "utf8")) as Publication;
    if (p.version !== 2 || p.exchange !== "KRX" || p.priceBasis !== "KRX_REGULAR_CLOSE" || !p.dates || !Number.isFinite(Date.parse(p.fetchedAt))) throw new Error("KRX 시총 이력 파일 오류");
    const dates = Object.keys(p.dates).sort();
    const latest = dates.at(-1);
    if (!latest || (p.priceTimeByDate
      ? p.priceTime !== closeTimeFor(latest) || dates.some(date => p.priceTimeByDate?.[date] !== closeTimeFor(date))
      : p.priceTime !== "15:30 KST")) throw new Error("KRX 시총 종가 시각 오류");
    return p;
  } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
}
export function matchingCaps(rows: { code: string; price: number | null }[], caps: Record<string, CapRow> | undefined): Record<string, number> {
  return Object.fromEntries(rows.flatMap(row => { const item = caps?.[row.code]; return item && Number.isSafeInteger(item.cap) && item.cap > 0 && item.close === row.price ? [[row.code, item.cap]] : []; }));
}

const deployedSectorCaps = deploymentReader(readSectorCaps);

export async function readHeatmapSectorCapitalization(day: NonNullable<MarketLiveArchiveResponse["day"]>) {
  const asOf = day.baselineDate;
  if (!day.stockTape?.stocks.length || asOf >= day.date || closeTimeFor(asOf) !== "15:30 KST") return undefined;

  const members = [...new Map(day.stockTape.stocks.map(stock => [stock.code, stock])).values()];
  const publication = await deployedSectorCaps().catch(() => null);
  const byCode = matchingCaps(members.map(({ code, close }) => ({ code, price: close })), publication?.dates[asOf]);
  if (Object.keys(byCode).length < members.length) {
    const fallback = await readMarketCaps().catch(() => null);
    if (fallback?.asOf === asOf && fallback.priceTime === "15:30 KST") {
      for (const { code, close, market } of members) {
        const cap = fallback.values[code];
        if (!Object.hasOwn(byCode, code) && fallback.securities?.[code]?.market === market && fallback.closes[code] === close && cap != null) byCode[code] = cap;
      }
    }
  }

  const expected = new Map<string, number>();
  for (const { sectors } of day.frames) for (const { name, total } of sectors) {
    expected.set(name, Math.max(total, expected.get(name) ?? 0));
  }
  const groups = new Map<string, { total: number; verified: number; cap: number }>();
  for (const { code, sector } of members) {
    const group = groups.get(sector) ?? { total: 0, verified: 0, cap: 0 };
    const cap = byCode[code];
    group.total++;
    if (cap != null) { group.cap += cap; group.verified++; }
    groups.set(sector, group);
  }
  const totals = Object.fromEntries([...groups].flatMap(([sector, { total, verified, cap }]) =>
    verified === total && total >= (expected.get(sector) ?? 0) && Number.isSafeInteger(cap) && cap > 0 ? [[sector, cap]] : []));
  return Object.keys(totals).length ? { asOf, totals } : undefined;
}
export async function collectSectorCaps() {
  const sectors = await readSectorPublication();
  if (!sectors) throw new Error("섹터 자료 없음");
  const dates = Object.keys(sectors.snapshots.kospi200).sort();
  const latest = dates.at(-1);
  if (!latest) throw new Error("섹터 거래일 없음");
  const old = await readSectorCaps().catch(() => null);
  const marketCaps = await readMarketCaps().catch(() => null);
  const collected: Publication["dates"] = {};
  const sourceByDate: NonNullable<Publication["sourceByDate"]> = {};
  const failures: string[] = [];
  let changed = false;
  for (const date of dates) {
    if (old?.dates[date]) {
      collected[date] = old.dates[date];
      if (old.sourceByDate?.[date]) sourceByDate[date] = old.sourceByDate[date];
      if (date !== latest || (["kospi200","kosdaq150"] as const).every(key =>
        sectors.snapshots[key][date].rows.every(({code,price}) => {
          const item = old.dates[date][code];
          return price != null && item?.close === price && item.cap > 0 &&
            (marketCaps?.asOf !== date || item.cap === marketCaps.values[code]);
        }))) continue;
    }
    try {
      const readDay = async (source: CapSource, load: (market: "STK" | "KSQ", rows: { code: string; price: number | null }[]) => Promise<Record<string, CapRow>>) => {
        const day: Record<string, CapRow> = {};
        for (const market of ["STK", "KSQ"] as const) {
          const universe = market === "STK" ? "kospi200" : "kosdaq150";
          const rows = sectors.snapshots[universe][date].rows;
          const caps = await load(market, rows);
          const matching = matchingCaps(rows, caps);
          const matched = Object.keys(matching).length;
          if (matched < (date === latest ? rows.length : Math.ceil(rows.length * 0.9))) throw new Error(`${market} 정규장 종가·시총 대조 부족 ${matched}/${rows.length}`);
          for (const code of Object.keys(matching)) day[code] = caps[code];
        }
        return { day, source };
      };
      const fromKrx = () => readDay("KRX_WEB", async (market) => parseSectorCaps(
        await krxClient.query("MDCSTAT01501", { trdDd: date.replaceAll("-", ""), mktId: market }), market,
      ));
      const fromNaver = () => readDay("NAVER_KRX_CLOSE", (market, rows) =>
        collectNaverSectorCaps(market === "STK" ? "KOSPI" : "KOSDAQ", date, rows),
      ).catch(error => {
        console.warn(date, "네이버 시총 확인 실패 · KRX 기준일 자료로 재조회", (error as Error).message);
        return fromKrx();
      });
      const result = marketCaps?.asOf === date
        ? await readDay(marketCaps.source === "KRX_WEB_VERIFIED" ? "KRX_WEB" : "NAVER_KRX_CLOSE", async (market, rows) =>
          Object.fromEntries(rows.flatMap(({ code }) => {
            const close = marketCaps.closes[code], cap = marketCaps.values[code];
            return close != null && cap != null && marketCaps.securities?.[code]?.market === (market === "STK" ? "KOSPI" : "KOSDAQ")
              ? [[code, { close, cap }]] : [];
          })),
        ).catch(error => {
          console.warn(date, "공통 시총 대조 실패 · 기준일 자료로 재조회", (error as Error).message);
          return date === latest ? fromNaver() : fromKrx();
        })
        : date === latest ? await fromNaver() : await fromKrx();
      collected[date] = result.day;
      sourceByDate[date] = result.source;
      changed = true;
      console.log(date, sourceByDate[date], "KRX 정규장 시총 확인");
    } catch (error) {
      failures.push(date + " " + (error as Error).message);
    }
  }
  const completedDates = Object.keys(collected);
  const lastCompleted = completedDates.at(-1);
  if (lastCompleted && (changed || !old?.priceTimeByDate ||
      completedDates.length !== Object.keys(old.dates).length)) {
    const priceTimeByDate = Object.fromEntries(completedDates.map(date => [date, closeTimeFor(date)]));
    await atomicJson(sectorCapsPath, {
      version: 2, exchange: "KRX", priceBasis: "KRX_REGULAR_CLOSE",
      priceTime: closeTimeFor(lastCompleted), priceTimeByDate, sourceByDate,
      fetchedAt: changed || !old ? new Date().toISOString() : old.fetchedAt, dates: collected,
    } satisfies Publication);
  }
  if (failures.length) throw new Error(failures.join(" · "));
}
