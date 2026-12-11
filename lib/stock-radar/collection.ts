import { krxCloseTime } from "@/config/market-calendar";
import fs from "node:fs/promises";
import path from "node:path";
import { atomicJson } from "@/lib/atomic-json";
import { localDate } from "@/lib/market/market-hours";
import { createInvestorKrxWebQuery } from "@/lib/sources/investor-flow-krx-web";
import { krxClient } from "@/lib/sources/krx-client";
import { fetchKrxDailyCloses } from "@/lib/sources/krx-daily-prices";
import { KrxOpenApiNoDataError, KrxOpenApiUnavailableError, requestKrxOpenApi } from "@/lib/sources/krx-openapi";
import { fetchNaverKrxStockBatch, fetchNaverStockMinuteChart } from "@/lib/sources/naver-market-live";
import { buildRadarSnapshot, isoDatePattern, marketCapFromNaverListedShares, parseNaverRadarQuote, parseRadarQuotes, parseRadarSecurities, radarHistoryLength, radarMarkets, type KrxRadarDay, type RadarSecurity } from "./krx";
import { fetchKrxRadarQuotes, matchesKrxRadarBenchmark, radarBenchmarkCodes } from "./krx-quotes";
import type { RadarMarket, RadarSnapshot } from "./model";

type Benchmarks = Record<RadarMarket, Map<string, number | null>>;
export const radarCacheDirectory = path.join(process.cwd(), "tmp", "stock-radar", "krx-v1");
const queryKrxWeb = createInvestorKrxWebQuery(undefined, undefined, { allowInvalidRows: true });
const webMarketIds = { KOSPI: "STK", KOSDAQ: "KSQ" } as const;

function cachePath(date: string) {
  return path.join(radarCacheDirectory, `${krxCloseTime(date).replace(":", "")}-${date}.json`);
}

function webMarketMatches(market: RadarMarket, value: unknown) {
  return value === market || (market === "KOSDAQ" && value === "KOSDAQ GLOBAL");
}

function parseListings(listings: Record<string, unknown>[], market: RadarMarket, date: string) {
  return parseRadarSecurities(listings.map(row => {
    if (!webMarketMatches(market, row.MKT_TP_NM)) throw new Error(`${date} ${market} KRX 종목기본정보 시장 불일치`);
    return { ...row, MKT_TP_NM: market, LIST_DD: String(row.LIST_DD ?? "").replaceAll("/", "-") };
  }), market, date);
}

export async function addMarketCapsToLegacyRadar(snapshot: RadarSnapshot): Promise<RadarSnapshot> {
  const publishedRows = snapshot.rows.map(row => ({ ...row }));
  const priced = publishedRows.filter(row => row.close !== null);
  for (let start = 0; start < priced.length; start += 400) {
    const batches = Array.from({ length: 4 }, (_, index) => priced.slice(start + index * 100, start + (index + 1) * 100)).filter(batch => batch.length);
    await Promise.all(batches.map(async batch => {
      const quotes = await fetchNaverKrxStockBatch(batch.map(row => row.code));
      for (const row of batch) row.marketCap = marketCapFromNaverListedShares(quotes[row.code], row, snapshot.asOf);
    }));
  }
  if (!publishedRows.some(row => row.marketCap !== null)) throw new Error(`${snapshot.asOf} KRX 상장주식 수 확인 실패`);
  return { ...snapshot, version: 2, rows: publishedRows };
}

async function collectBenchmarks(asOf: string): Promise<Benchmarks> {
  const read = async (market: RadarMarket) => {
    const points = await fetchKrxDailyCloses(radarBenchmarkCodes[market], asOf, fetch, radarHistoryLength + 7);
    return new Map(points.map(point => [point.date, point.close]));
  };
  const [KOSPI, KOSDAQ] = await Promise.all([read("KOSPI"), read("KOSDAQ")]);
  return { KOSPI, KOSDAQ };
}

function verifiedMarket(day: KrxRadarDay, market: RadarMarket, benchmarks: Benchmarks) {
  const current = day.markets?.[market];
  const reference = benchmarks[market].get(day.date);
  return current && Object.keys(current).length >= 100 && matchesKrxRadarBenchmark(market, current, reference);
}

async function collectOfficialDay(date: string, benchmarks: Benchmarks, useCache: boolean, allowVerifiedWeb = false): Promise<KrxRadarDay> {
  const priceTime = krxCloseTime(date);
  const file = cachePath(date);
  if (useCache) {
    try {
      const cached = JSON.parse(await fs.readFile(file, "utf8")) as KrxRadarDay;
      if (cached?.date === date && cached.priceTime === priceTime &&
          (cached.source === "KRX_OPEN_API" || (allowVerifiedWeb && priceTime === "15:30" && cached.source === "KRX_WEB_VERIFIED")) &&
          radarMarkets.every(market => verifiedMarket(cached, market, benchmarks))) return cached;
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  const [KOSPI, KOSDAQ] = await Promise.all(radarMarkets.map(market => fetchKrxRadarQuotes(market, date)));
  const day: KrxRadarDay = { date, source: "KRX_OPEN_API", priceTime, markets: { KOSPI, KOSDAQ } };
  for (const market of radarMarkets) {
    if (!verifiedMarket(day, market, benchmarks)) throw new Error(`${date} ${market} KRX ${priceTime} 종가 교차검증 실패`);
  }
  await atomicJson(file, day);
  return day;
}

async function collectNaverDay(date: string, securities: RadarSecurity[], benchmarks: Benchmarks): Promise<KrxRadarDay> {
  const day: KrxRadarDay = { date, source: "NAVER_KRX_CLOSE", priceTime: "15:30", markets: { KOSPI: {}, KOSDAQ: {} } };
  const batches: RadarSecurity[][] = [];
  const needsPrint: { security: RadarSecurity; row: unknown }[] = [];
  for (let i = 0; i < securities.length; i += 100) batches.push(securities.slice(i, i + 100));
  for (let i = 0; i < batches.length; i += 4) {
    await Promise.all(batches.slice(i, i + 4).map(async batch => {
      const rows = await fetchNaverKrxStockBatch(batch.map(item => item.code));
      for (const item of batch) {
        const quote = parseNaverRadarQuote(rows[item.code], item, date);
        if (quote) day.markets[item.market][item.code] = quote;
        else if (rows[item.code]) needsPrint.push({ security: item, row: rows[item.code] });
      }
    }));
  }

  const closeAt = Date.parse(`${date}T15:30:00+09:00`);
  const session = { date, closeAt, openAt: Date.parse(`${date}T09:00:00+09:00`), now: Date.now() };
  const stamp = `${date.replaceAll("-", "")}153000`;
  for (let i = 0; i < needsPrint.length; i += 12) {
    await Promise.allSettled(needsPrint.slice(i, i + 12).map(async ({ security, row }) => {
      const chart = await fetchNaverStockMinuteChart(security.code, session, AbortSignal.timeout(6500));
      if (!Array.isArray(chart.priceInfos)) return;
      const closing = chart.priceInfos.find(item => item?.localDateTime === stamp);
      if (!closing || !Number.isFinite(Number(closing.currentPrice)) || !Number.isFinite(Number(closing.accumulatedTradingVolume))) return;
      const quote = parseNaverRadarQuote(row, security, date, { price: Number(closing.currentPrice), volume: Number(closing.accumulatedTradingVolume) });
      if (quote) day.markets[security.market][security.code] = quote;
    }));
  }
  for (const market of radarMarkets) {
    if (!verifiedMarket(day, market, benchmarks)) throw new Error(`${date} ${market} 네이버 KRX 15:30 종가 교차검증 실패`);
  }
  return day;
}

async function collectWebQuotes(date: string, benchmarks: Benchmarks) {
  const day: KrxRadarDay = { date, source: "KRX_WEB_VERIFIED", priceTime: "15:30", markets: { KOSPI: {}, KOSDAQ: {} } };
  const trdDd = date.replaceAll("-", "");
  await Promise.all(radarMarkets.map(async market => {
    const records = (await collectWebSessionRows(date, market)).map(row => ({
      ...row, ISU_CD: row.ISU_SRT_CD, BAS_DD: trdDd, MKT_NM: market,
    }));
    day.markets[market] = parseRadarQuotes(records, market, date);
    if (!verifiedMarket(day, market, benchmarks)) throw new Error(`${date} ${market} KRX 웹 15:30 종가 교차검증 실패`);
  }));
  await atomicJson(cachePath(date), day);
  return day;
}

async function collectWebSessionRows(date: string, market: RadarMarket): Promise<Record<string, unknown>[]> {
  const daily = await queryKrxWeb("MDCSTAT01501", { trdDd: date.replaceAll("-", ""), mktId: webMarketIds[market] });
  if (!Array.isArray(daily.OutBlock_1) || daily.OutBlock_1.length < 100) throw new Error(`${date} ${market} KRX 웹 일별시세 누락`);
  if (daily.OutBlock_1.some(row => !webMarketMatches(market, row.MKT_NM))) {
    throw new Error(`${date} ${market} KRX 웹 일별시세 시장 불일치`);
  }
  return daily.OutBlock_1;
}

async function recoverDelistedListings(date: string, market: RadarMarket, missingCodes: Set<string>) {
  const today = localDate(Date.now());
  if (today <= date) return [];
  const response = await krxClient.query("dbms/MDC/STAT/issue/MDCSTAT23801", {
    mktId: webMarketIds[market], isuCd: "ALL", strtDd: date.replaceAll("-", ""), endDd: today.replaceAll("-", ""),
  });
  if (!Array.isArray(response.output)) throw new Error(`${date} ${market} KRX 상장폐지종목 현황 응답 오류`);

  return response.output.flatMap(row => {
    if (!row || !missingCodes.has(row.ISU_CD) || !webMarketMatches(market, row.MKT_NM)) return [];
    const listedOn = String(row.LIST_DD ?? "").replaceAll("/", "-");
    const delistedOn = String(row.DELIST_DD ?? "").replaceAll("/", "-");
    if (!isoDatePattern.test(listedOn) || !isoDatePattern.test(delistedOn) ||
        listedOn > date || delistedOn <= date || delistedOn > today) return [];
    return [{ ...row, ISU_SRT_CD: row.ISU_CD, ISU_ABBRV: row.ISU_NM, MKT_TP_NM: market, LIST_DD: listedOn }];
  });
}

async function collectWebMarketUniverse(date: string, market: RadarMarket, sessionCodes: Set<string>) {
  const listings = await krxClient.query("MDCSTAT01901", { mktId: webMarketIds[market] });
  if (!Array.isArray(listings.OutBlock_1)) throw new Error(`${date} ${market} KRX 웹 종목기본정보 누락`);
  const matched = listings.OutBlock_1.filter(row => sessionCodes.has(row.ISU_SRT_CD));
  const matchedCodes = new Set(matched.map(row => row.ISU_SRT_CD));
  const missingCodes = new Set([...sessionCodes].filter(code => !matchedCodes.has(code)));
  const recovered = missingCodes.size ? await recoverDelistedListings(date, market, missingCodes) : [];
  const recoveredCodes = new Set(recovered.map(row => row.ISU_SRT_CD));
  const missing = [...missingCodes].filter(code => !recoveredCodes.has(code));
  if (missing.length) throw new Error(`${date} ${market} KRX 웹 종목기본정보 ${missing.length}종목 누락 · ${missing.slice(0, 30).join(", ")}`);
  const securities = parseListings([...matched, ...recovered], market, date);
  if (securities.length < 100) throw new Error(`${date} ${market} KRX 웹 보통주 목록 누락`);
  if (recovered.length) console.log(`${date} ${market} KRX 상장폐지 이력으로 ${recovered.length}종목 확인 · ${[...recoveredCodes].join(", ")}`);
  return securities;
}

async function collectWebUniverse(day: KrxRadarDay) {
  const results = await Promise.all(radarMarkets.map(market =>
    collectWebMarketUniverse(day.date, market, new Set(Object.keys(day.markets[market])))));
  const securities = results.flat();
  if (new Set(securities.map(item => item.code)).size !== securities.length) throw new Error("KRX 웹 보통주 목록 중복");
  return securities;
}

export async function collectDatedRadarUniverse(date: string) {
  const groups = await Promise.all(radarMarkets.map(async market => {
    try {
      const service = market === "KOSPI" ? "sto/stk_isu_base_info" : "sto/ksq_isu_base_info";
      const listings = await requestKrxOpenApi(service, date.replaceAll("-", ""));
      const securities = parseListings(listings, market, date);
      if (securities.length < 100) throw new Error("KRX Open API 보통주 목록 누락");
      return securities;
    } catch (error) {
      console.log(`${date} ${market} KRX 날짜별 종목 목록 확인 보류 · ${(error as Error).message}`);
      // The session rows are verified against Naver regular closes by queryKrxWeb.
      // Only the codes are used for membership. Prices and volumes are collected separately.
      const session = await collectWebSessionRows(date, market);
      return collectWebMarketUniverse(date, market, new Set(session.map(row => String(row.ISU_SRT_CD))));
    }
  }));
  return groups.flat();
}

async function collectHistoricalDay(date: string, benchmarks: Benchmarks, useWebFallback: boolean) {
  try {
    return await collectOfficialDay(date, benchmarks, true, true);
  } catch (error) {
    if (!useWebFallback || krxCloseTime(date) !== "15:30" || !(error instanceof KrxOpenApiUnavailableError)) throw error;
    return collectWebQuotes(date, benchmarks);
  }
}

export async function collectStockRadar(asOf: string, { force = false, useKrxWeb = false, useWebFallback = false } = {}) {
  if (krxCloseTime(asOf) !== "15:30") throw new Error(`${asOf} 특별 운영일 KRX 15:30 종가 없음`);
  const benchmarks = await collectBenchmarks(asOf);
  const dated = [...benchmarks.KOSPI.keys()];
  const historyStart = dated.filter(date => krxCloseTime(date) === "15:30").at(-radarHistoryLength);
  if (!historyStart) throw new Error("KRX 거래일 이력 부족");
  const dates = dated.filter(date => date >= historyStart);
  const kosdaqDates = [...benchmarks.KOSDAQ.keys()].filter(date => date >= historyStart);
  if (dates.length !== kosdaqDates.length || dates.some((date, index) => kosdaqDates[index] !== date)) throw new Error("코스피·코스닥 거래일 이력 불일치");

  let latest: KrxRadarDay;
  let priorUniverse: { date: string; securities: RadarSecurity[] } | undefined;
  if (useKrxWeb) {
    latest = await collectWebQuotes(asOf, benchmarks);
  } else {
    try {
      latest = await collectOfficialDay(asOf, benchmarks, !force);
    } catch (error) {
      if (useWebFallback && error instanceof KrxOpenApiUnavailableError) {
        console.log(`${error.message} · KRX 웹 통계에서 재조회`);
        latest = await collectWebQuotes(asOf, benchmarks);
      } else {
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
        if (today !== asOf || !(error instanceof KrxOpenApiNoDataError)) throw error;
        const date = dates.at(-2)!;
        const securities = await collectWebUniverse(await collectHistoricalDay(date, benchmarks, true));
        priorUniverse = { date, securities };
        latest = await collectNaverDay(asOf, securities, benchmarks);
      }
    }
  }
  const securities = priorUniverse?.securities ?? await collectWebUniverse(latest);

  const history: KrxRadarDay[] = [];
  const priorDates = dates.slice(0, -1);
  for (let i = 0; i < priorDates.length; i += 4) {
    history.push(...await Promise.all(priorDates.slice(i, i + 4).map(date => collectHistoricalDay(date, benchmarks, useKrxWeb || useWebFallback))));
    if (i > 0 && i % 40 === 0) console.log(`KRX 레이더 이력 ${history.length}/${priorDates.length} 거래일 확인`);
  }
  const snapshot = buildRadarSnapshot(asOf, [...history, latest], securities, new Date().toISOString(), priorUniverse?.date ?? asOf);
  for (const market of radarMarkets) {
    const rows = snapshot.rows.filter(row => row.market === market);
    if (!rows.some(row => row.metrics["52w"])) throw new Error(`${market} KRX 52주 분석 가능 종목 없음`);
  }
  return snapshot;
}
