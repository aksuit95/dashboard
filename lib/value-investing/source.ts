import { localDate } from "@/lib/market/market-hours";
import fs from "node:fs/promises";
import path from "node:path";
import { krxCloseTime } from "@/config/market-calendar";
import { dartFetch, extractDocuments } from "@/lib/events/dart-earnings";
import { atomicJson } from "@/lib/atomic-json";
import { dartRequest, DartApiError } from "@/lib/financials/source";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { readIndexBars } from "@/lib/sources/index-bars";
import { fetchKrxDailyCloses } from "@/lib/sources/krx-daily-prices";
import { requestKrxOpenApi } from "@/lib/sources/krx-openapi";
import { parseRadarQuotes } from "@/lib/stock-radar/krx";
import { normalizeDartReport } from "./dart";
import { shiftUp, type Rate, type Scope, type ValuePublication, type ValueQuote, type ValueReport } from "./model";

const publicationPath = path.join(process.cwd(), "data", "value-investing", "shift-up.json");
const reportCode = { 1: "11013", 2: "11012", 3: "11014", 4: "11011" } as const;
const quarterEnd = (year: number, quarter: ValueReport["quarter"]) => `${year}-${["03-31", "06-30", "09-30", "12-31"][quarter - 1]}`;
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const scopes = ["CFS", "OFS"] as const;

export function valueMarketDate(now = new Date()) {
  return reviewedCloseSession(now, 0);
}

export function verifiedQuote(quote: ValueQuote | null | undefined): quote is ValueQuote {
  return Boolean(quote && isoDate.test(quote.date) && krxCloseTime(quote.date) === "15:30" &&
    (quote.source === "KRX_OPEN_API" || quote.source === "NAVER_KRX_CLOSE" || quote.source === "KRX_WEB_VERIFIED") && quote.exchange === "KRX" && quote.priceTime === "15:30 KST" &&
    Number.isSafeInteger(quote.close) && quote.close > 0 && Number.isSafeInteger(quote.shares) && quote.shares > 0 &&
    Number.isSafeInteger(quote.marketCap) && quote.marketCap === quote.close * quote.shares &&
    Date.parse(quote.fetchedAt) >= Date.parse(`${quote.date}T15:30:00+09:00`));
}

export async function readValuePublication(): Promise<ValuePublication | null> {
  let saved: ValuePublication;
  try { saved = JSON.parse(await fs.readFile(publicationPath, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  return validateValuePublication(saved, shiftUp.code);
}

export function validateValuePublication(saved: ValuePublication, code: string): ValuePublication {
  if (saved.version !== 1 || saved.code !== code || !isoDate.test(saved.marketDate) ||
    !Number.isFinite(Date.parse(saved.publishedAt)) || !Array.isArray(saved.reports) || !saved.periodQuotes ||
    new Set(saved.reports.map(r => `${r.scope}:${r.end}`)).size !== saved.reports.length ||
    saved.reports.some(r => !scopes.includes(r.scope) || ![1, 2, 3, 4].includes(r.quarter) ||
      r.end !== quarterEnd(r.year, r.quarter) || !/^\d{14}$/.test(r.receipt) ||
      r.audit.some(row => row.api !== row.original && (row.statement !== "CF" || row.api !== -row.original))) ||
    (saved.market && (!verifiedQuote(saved.market) || saved.market.date !== saved.marketDate)) ||
    Object.entries(saved.periodQuotes).some(([end, quote]) => !isoDate.test(end) ||
      (quote != null && (!verifiedQuote(quote) || quote.date > end || Date.parse(end) - Date.parse(quote.date) > 7 * 86400000))) ||
    (saved.rate && (saved.rate.date !== saved.marketDate || !Number.isFinite(saved.rate.percent)))) {
    throw new Error("가치투자 저장 자료 검증 실패");
  }
  return saved;
}

async function collectReports(now: Date, key: string, previous: ValuePublication | null, onProgress: (message: string) => void) {
  const profile = await dartRequest("company.json", { corp_code: shiftUp.corpCode });
  if (profile.stock_code !== shiftUp.code || profile.acc_mt !== "12") throw new Error("DART 시프트업 종목코드·결산월 불일치");
  const end = localDate(now.getTime());
  const firstYear = Math.max(2024, Number(end.slice(0, 4)) - 3);
  const response = await dartFetch("list.json", { corp_code: shiftUp.corpCode, bgn_de: `${firstYear}0101`, end_de: end.replaceAll("-", ""),
    pblntf_ty: "A", last_reprt_at: "Y", page_count: "100" }, key);
  const list = await response.json() as {status?: string; total_page?: number; list?: {corp_code: string; report_nm: string; rcept_no: string; rcept_dt: string}[]};
  if (list.status !== "000" || list.total_page !== 1 || !Array.isArray(list.list)) throw new Error("DART 시프트업 정기공시 목록 조회 실패");
  const reports: ValueReport[] = [];
  for (const filing of list.list) {
    const match = filing.report_nm.match(/(?:사업|반기|분기)보고서\s*\((\d{4})\.(03|06|09|12)\)$/);
    if (!match || Number(match[1]) < firstYear) continue;
    if (!/^\d{14}$/.test(filing.rcept_no) || filing.corp_code !== shiftUp.corpCode || filing.rcept_dt !== filing.rcept_no.slice(0, 8)) {
      throw new Error("DART 시프트업 공시 식별자 불일치");
    }
    const year = Number(match[1]), quarter = Number(match[2]) / 3 as ValueReport["quarter"];
    const existing = previous?.reports.filter(r => r.receipt === filing.rcept_no) ?? [];
    if (existing.length) {
      reports.push(...existing);
      continue;
    }
    const zip = await dartFetch("document.xml", { rcept_no: filing.rcept_no }, key);
    const xml = extractDocuments(Buffer.from(await zip.arrayBuffer())).find(doc => /<DOCUMENT-NAME\b[^>]*>(?:사업|반기|분기)보고서<\/DOCUMENT-NAME>/.test(doc));
    if (!xml) throw new Error(`${filing.rcept_no} DART 정기보고서 원문 없음`);
    for (const scope of scopes) {
      let data: Record<string, unknown>;
      try {
        data = await dartRequest("fnlttSinglAcntAll.json", { corp_code: shiftUp.corpCode, bsns_year: String(year), reprt_code: reportCode[quarter], fs_div: scope });
      } catch (error) {
        if (error instanceof DartApiError && error.status === "013") continue;
        throw error;
      }
      if (!Array.isArray(data.list) || data.list[0]?.rcept_no !== filing.rcept_no) throw new Error(`${year}Q${quarter} ${scope} DART 원문·계정 접수번호 불일치`);
      const report = normalizeDartReport(data.list, xml, year, quarter, scope, now);
      reports.push(report);
      onProgress(`${report.end} ${scope} · ${report.receipt} · ${report.audit.length}개 계정 대조`);
    }
  }
  if (!reports.length) throw new Error("DART 시프트업 재무제표가 없습니다.");
  return reports.sort((a, b) => a.end.localeCompare(b.end) || a.scope.localeCompare(b.scope));
}

export async function collectRate(asOf: string): Promise<Rate> {
  const date = asOf.replaceAll("-", "");
  const key = process.env.ECOS_API_KEY?.trim() || "sample";
  try {
    const response = await fetch(`https://ecos.bok.or.kr/api/StatisticSearch/${encodeURIComponent(key)}/json/kr/1/1/817Y002/D/${date}/${date}/010210000`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error();
    const { StatisticSearch } = await response.json();
    const row = StatisticSearch?.row?.[0];
    const percent = Number(row?.DATA_VALUE);
    if (row?.TIME !== date || row.STAT_CODE !== "817Y002" || row.ITEM_CODE1 !== "010210000" ||
      row.ITEM_NAME1 !== "국고채(10년)" || row.UNIT_NAME !== "연%" || !Number.isFinite(percent)) throw new Error();
    return { date: asOf, percent, fetchedAt: new Date().toISOString() };
  } catch { throw new Error(`${asOf} 한국은행 ECOS 10년 국고채 수익률 결측`); }
}

async function collectQuotes(asOf: string, reports: ValueReport[], previous: ValuePublication | null, warnings: string[]) {
  const ends = new Set(reports.flatMap(r => [r.end, quarterEnd(r.year - 1, r.quarter)]).filter(end => end >= shiftUp.listedOn));
  const calendar = await readIndexBars().catch(() => null);
  const dates = calendar?.markets.kospi.map(r => r.date) ?? [];
  const regular = krxCloseTime(asOf) === "15:30";
  const referenceThrough = regular ? asOf : dates.filter(d => d < asOf).at(-1);
  let reference: Map<string, number | null> | undefined;
  const missingHistorical = [...ends].some(end => !previous?.periodQuotes[end]);
  async function collect(date: string) {
    if (krxCloseTime(date) !== "15:30") throw new Error(`${date} KRX 15:30 정규장 종가 없음`);
    const rows = await requestKrxOpenApi("sto/stk_bydd_trd", date.replaceAll("-", ""));
    const raw = rows.filter(row => row.ISU_CD === shiftUp.code);
    const item = parseRadarQuotes(raw, "KOSPI", date)[shiftUp.code];
    if (!item || item.volume <= 0 || item.close !== reference?.get(date)) throw new Error(`${date} 시프트업 KRX 15:30 종가 교차대조 실패`);
    return { date, exchange: "KRX", priceTime: "15:30 KST", source: "KRX_OPEN_API", close: item.close,
      shares: item.shares, marketCap: item.close * item.shares, fetchedAt: new Date().toISOString() } satisfies ValueQuote;
  }
  const savedMarket = previous?.market?.date === asOf ? previous.market : null;
  if (referenceThrough && (!savedMarket || missingHistorical)) {
    const first = [...ends].sort()[0] ?? referenceThrough;
    const count = missingHistorical ? Math.ceil((Date.parse(referenceThrough) - Date.parse(first)) / 86400000 * 0.75) + 20 : 1;
    try { reference = new Map((await fetchKrxDailyCloses(shiftUp.code, referenceThrough, fetch, Math.max(1, count))).map(r => [r.date, r.close])); }
    catch { warnings.push(`${referenceThrough} 기준 네이버 KRX 정규장 일봉 교차대조 자료 없음`); }
  }
  const market = savedMarket ?? await collect(asOf).catch((error: Error) => { warnings.push(error.message); return null; });
  const periodQuotes: ValuePublication["periodQuotes"] = {};
  for (const end of [...ends].sort()) {
    const saved = previous?.periodQuotes[end];
    const date = dates.filter(d => d <= end).at(-1);
    periodQuotes[end] = saved ?? (date && date <= asOf && Date.parse(end) - Date.parse(date) <= 7 * 86400000 ?
      await collect(date).catch((error: Error) => { warnings.push(`${end} 결산일 시총 · ${error.message}`); return null; }) : null);
  }
  return { market, periodQuotes };
}

export async function collectValuePublication(now = new Date(), onProgress: (message: string) => void = () => {}) {
  const key = process.env.DART_API_KEY?.trim();
  if (!key) throw new Error("DART_API_KEY 설정이 필요합니다.");
  const previous = await readValuePublication();
  const marketDate = valueMarketDate(now);
  const reports = await collectReports(now, key, previous, onProgress);
  const warnings: string[] = [];
  const [{ market, periodQuotes }, rate] = await Promise.all([
    collectQuotes(marketDate, reports, previous, warnings),
    previous?.rate?.date === marketDate ? previous.rate : collectRate(marketDate).catch((error: Error) => { warnings.push(error.message); return null; }),
  ]);
  const result: ValuePublication = { version: 1, code: shiftUp.code, publishedAt: new Date().toISOString(), reports,
    marketDate, market, periodQuotes, rate, warnings };
  await atomicJson(publicationPath, result);
  return result;
}
