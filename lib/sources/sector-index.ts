import fs from "node:fs/promises";
import path from "node:path";
import { krxCloseTime } from "@/config/market-calendar";
import type { MinerviniUniverse } from "@/config/minervini";
import { previousYearEndSession, sectorReturnPeriods, type ReturnPeriod } from "@/lib/market/sector-returns";
import { readNaverSectorJson } from "@/lib/sources/naver-sector-data";
import { fetchKrxDailyCloses } from "@/lib/sources/krx-daily-prices";

type IndexPriceTime = `${ReturnType<typeof krxCloseTime>} KST`;
export type IndexDaily = { priceTime?: IndexPriceTime; close: number; previousDate: string; previousClose: number; change: number };
export type IndexPublication = { version: 1; exchange: "KRX"; source?: "NAVER_KRX_INDEX"; priceTime: IndexPriceTime; fetchedAt: string; sessions?: string[]; series: Record<MinerviniUniverse, Record<string, IndexDaily>> };
export type IndexPeriodReturns = Partial<Record<ReturnPeriod, Pick<IndexDaily, "change" | "previousDate">>>;
export const indexPath = path.join(process.cwd(), "data", "sectors", "index-daily.json");

export function indexPeriodReturns(publication: IndexPublication | null, universe: MinerviniUniverse, asOf: string): IndexPeriodReturns {
  const series = publication?.series[universe];
  const current = series?.[asOf];
  if (!current || !Number.isFinite(current.close) || current.close <= 0) return {};
  const hasRegularClose = (date: string, price: IndexDaily) => krxCloseTime(date) === "15:30"
    ? price.priceTime == null || price.priceTime === "15:30 KST"
    : publication?.source === "NAVER_KRX_INDEX" && price.priceTime === `${krxCloseTime(date)} KST`;
  if (!hasRegularClose(asOf, current)) return {};
  const sessions = publication?.sessions ?? [];
  const end = sessions.indexOf(asOf);
  const result: IndexPeriodReturns = {};
  for (const period of sectorReturnPeriods) {
    const { id } = period;
    const date = id === "ytd" ? previousYearEndSession(sessions, asOf) : sessions[end - period.days];
    const base = date ? series?.[date] : undefined;
    if (date && base && hasRegularClose(date, base) && Number.isFinite(base.close) && base.close > 0) {
      result[id] = { change: (current.close / base.close - 1) * 100, previousDate: date };
    } else if (id === "1d" && end === -1 && Number.isFinite(current.change) &&
        (krxCloseTime(current.previousDate) === "15:30" || publication?.source === "NAVER_KRX_INDEX" &&
          current.priceTime === `${krxCloseTime(asOf)} KST`)) {
      // Older publications already verified their daily comparison but have no session list.
      result[id] = { change: current.change, previousDate: current.previousDate };
    }
  }
  return result;
}
export function parseIndexHistory(payload: unknown, through: string, sessions: string[]): Record<string, IndexDaily> {
  const rows = (payload as { output?: Record<string, unknown>[] })?.output;
  if (!Array.isArray(rows) || rows.length < 2) throw new Error("KRX 지수 이력 부족");
  const parsed = rows.map(row => {
    const date = String(row.TRD_DD ?? "").replaceAll("/", "-");
    const raw = String(row.CLSPRC_IDX ?? "").replaceAll(",", "");
    const close = /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : NaN;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || !Number.isFinite(close) || close <= 0 || date > through) throw new Error("KRX 지수 종가 오류");
    return { date, close };
  });
  for (let i = 1; i < parsed.length; i++) if (parsed[i - 1].date <= parsed[i].date) throw new Error("KRX 지수 날짜 순서 오류");
  if (parsed[0].date !== through) throw new Error("KRX 지수 최신 종가 미반영");
  const previous = new Map(sessions.slice(1).map((date, i) => [date, sessions[i]]));
  return Object.fromEntries(parsed.slice(0, -1).flatMap((row, i) => {
    const prior = parsed[i + 1];
    if (previous.get(row.date) !== prior.date) return [];
    return [[row.date, { priceTime: `${krxCloseTime(row.date)} KST`, close: row.close, previousDate: prior.date, previousClose: prior.close, change: (row.close / prior.close - 1) * 100 }]];
  }));
}
const naverIndices = {
  kospi200: { code: "KPI200", name: "코스피200", exchange: "KS" },
  kosdaq150: { code: "KQI150", name: "코스닥150", exchange: "KQ" },
} as const;

export function parseNaverSectorIndex(
  universe: MinerviniUniverse, summary: unknown, history: unknown, through: string,
  sessions: string[], previous: Record<string, IndexDaily>, archivedCloses: Record<string, number> = {},
) {
  const spec = naverIndices[universe];
  const info = summary as {
    itemCode?: string; stockEndType?: string; stockName?: string; localTradedAt?: string; marketStatus?: string;
    closePrice?: string; stockExchangeType?: { code?: string; zoneId?: string; endTime?: string };
  };
  const timestamp = info?.localTradedAt;
  const observed = typeof timestamp === "string" && timestamp.endsWith("+09:00") && Number.isFinite(Date.parse(timestamp))
    ? timestamp.slice(0, 10) : "";
  if (info?.itemCode !== spec.code || info.stockEndType !== "index" || typeof info.stockName !== "string" ||
      info.stockName.replace(/\s/g, "") !== spec.name || info.stockExchangeType?.code !== spec.exchange ||
      info.stockExchangeType.zoneId !== "Asia/Seoul" || info.stockExchangeType.endTime !== "1530" || observed < through ||
      !Array.isArray(history)) throw new Error("네이버 KRX 지수 식별 실패 · " + spec.name);

  const sessionDates = new Set(sessions);
  const output = history.flatMap(row => {
    const date = row?.localTradedAt;
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("네이버 지수 거래일 오류");
    if (!sessionDates.has(date)) return [];
    if (previous[date] && previous[date].close !== Number(String(row.closePrice).replaceAll(",", ""))) {
      throw new Error(date + " " + spec.name + " 저장된 KRX 종가와 불일치");
    }
    return [{ TRD_DD: date, CLSPRC_IDX: row.closePrice }];
  });
  for (let i = 1; i < output.length; i++) {
    if (output[i - 1].TRD_DD <= output[i].TRD_DD) throw new Error("네이버 지수 날짜 순서 오류");
  }
  const reported = new Set(output.map(row => row.TRD_DD));
  const backfill = sessions.flatMap(date => {
    if (date >= through || reported.has(date) || krxCloseTime(date) !== "15:30") return [];
    const close = previous[date]?.close ?? archivedCloses[date];
    return Number.isFinite(close) && close > 0 ? [{ TRD_DD: date, CLSPRC_IDX: close }] : [];
  });
  const combined = [...output, ...backfill].sort((a, b) => b.TRD_DD.localeCompare(a.TRD_DD));
  const days = parseIndexHistory({ output: combined }, through, sessions);
  const latest = days[through];
  const closeConfirmed = observed !== through || (info.marketStatus === "CLOSE" &&
    Date.parse(timestamp!) >= Date.parse(through + "T" + krxCloseTime(through) + ":00+09:00") &&
    latest?.close === Number(String(info.closePrice).replaceAll(",", "")));
  if (!latest || !closeConfirmed) {
    throw new Error(through + " " + spec.name + " 네이버 KRX 정규장 종가 확인 실패");
  }
  return days;
}

async function readArchivedCloses(universe: MinerviniUniverse): Promise<Record<string, number>> {
  const directory = universe === "kospi200" ? "data" : "data/short-selling-kosdaq150";
  const raw = await fs.readFile(path.join(process.cwd(), directory, "market_history.json"), "utf8").catch(() => null);
  if (raw == null) return {};
  const archive = JSON.parse(raw);
  const basis = archive.price_basis;
  if (archive.schema_version !== "short-selling.krx-close.v1" || archive.universe !== universe || archive.is_sample !== false ||
      basis?.exchange !== "KRX" || basis.session !== "regular" || basis.price_time !== "15:30:00" ||
      basis.timezone !== "Asia/Seoul" || basis.adjusted !== false || !Array.isArray(archive.rows)) return {};
  return Object.fromEntries(archive.rows.flatMap((row: { date: string; session_status: string; index_close: number }) =>
    row.session_status === "trading" && Number.isFinite(row.index_close) && row.index_close > 0 ? [[row.date, row.index_close]] : []));
}

export async function collectIndexPublication(through: string, previous?: IndexPublication | null): Promise<IndexPublication> {
  // Keep enough sessions for 252-day returns on all recent date selections.
  const sessions = (await fetchKrxDailyCloses("005930", through, fetch, 300)).map(row => row.date);
  const series = {} as IndexPublication["series"];
  for (const universe of Object.keys(naverIndices) as MinerviniUniverse[]) {
    const path = "index/" + naverIndices[universe].code;
    const [basic, ...pages] = await Promise.all([
      readNaverSectorJson(path + "/basic"),
      ...Array.from({ length: 6 }, (_, index) => readNaverSectorJson(`${path}/price?pageSize=60&page=${index + 1}`)),
    ]);
    if (pages.some(page => !Array.isArray(page))) throw new Error("네이버 KRX 지수 이력 없음");
    const archivedCloses = await readArchivedCloses(universe);
    series[universe] = parseNaverSectorIndex(universe, basic, pages.flat(), through, sessions, previous?.series[universe] ?? {}, archivedCloses);
  }
  return {
    version: 1, exchange: "KRX", source: "NAVER_KRX_INDEX", priceTime: `${krxCloseTime(through)} KST`,
    fetchedAt: new Date().toISOString(), sessions, series,
  };
}

export async function fetchNaverSectorIndex(universe: MinerviniUniverse, through: string) {
  const path = "index/" + naverIndices[universe].code;
  const [basic, sessions, ...pages] = await Promise.all([
    readNaverSectorJson(path + "/basic"),
    fetchKrxDailyCloses("005930", through, fetch, 121).then(rows => rows.map(row => row.date)),
    ...[1, 2, 3].map(page => readNaverSectorJson(`${path}/price?pageSize=60&page=${page}`)),
  ]);
  if (pages.some(page => !Array.isArray(page))) throw new Error("네이버 KRX 지수 이력 없음");
  const series = parseNaverSectorIndex(universe, basic, pages.flat(), through, sessions, {});
  if (Object.keys(series).length !== sessions.length - 1) throw new Error(`${through} 네이버 KRX 지수 이력 누락`);
  return series;
}
export async function readIndexPublication(): Promise<IndexPublication | null> {
  try {
    const p = JSON.parse(await fs.readFile(indexPath, "utf8")) as IndexPublication;
    if (p.version !== 1 || p.exchange !== "KRX" || (p.priceTime !== "15:30 KST" && p.priceTime !== "16:30 KST") || !p.series?.kospi200 || !p.series?.kosdaq150 || !Number.isFinite(Date.parse(p.fetchedAt))) throw new Error("KRX 지수 파일 오류");
    if (p.sessions !== undefined && (!Array.isArray(p.sessions) || p.sessions.some((date, i) =>
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || (i > 0 && p.sessions![i - 1] >= date)))) throw new Error("KRX 지수 거래일 순서 오류");
    return p;
  } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
}
