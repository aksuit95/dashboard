import { krxCloseTime } from "@/config/market-calendar";
import { fetchKrxDailyCloses, fetchKrxDailyObservations } from "@/lib/sources/krx-daily-prices";
import { fetchNaverKrxStockBatch } from "@/lib/sources/naver-market-live";
import { readMarketCaps } from "@/lib/valuation/market-caps";
import { collectDatedRadarUniverse } from "./collection";
import { marketCapFromNaverListedShares, radarHistoryLength, radarMarkets } from "./krx";
import { radarBenchmarkCodes } from "./krx-quotes";
import { calculateRadarMetrics, radarPeriods, type RadarRow, type RadarSnapshot } from "./model";

type Observation = Awaited<ReturnType<typeof fetchKrxDailyObservations>>[number];

export function extendRadarSeries(previous: Pick<RadarSnapshot, "asOf" | "series">, row: RadarRow, days: string[], observations: Map<string, Observation>, lastCap: number | null = null) {
  const saved = previous.series[row.code];
  let prices = saved?.prices.slice() ?? [];
  let adjustedFrom = saved?.adjustedFrom ?? null;
  const recollect = days[0] === previous.asOf;
  if (recollect) prices.pop();
  let prior = recollect ? prices.at(-1) ?? null : row.close;
  for (const date of days) {
    const point = observations.get(date);
    if (point?.reference == null || point.reference !== prior || !point.volume) {
      const ratio = !recollect && days.length === 1 && row.marketCap && row.close && lastCap && point?.close
        ? (row.marketCap / row.close) / (lastCap / point.close) : null;
      if (ratio && point?.volume && point.reference != null && (ratio <= 0.9 || ratio >= 1.1) &&
          Math.abs(row.close! * ratio - point.reference) < 1e-8) {
        prices = prices.map(price => Math.round(price * ratio * 1e8) / 1e8);
        adjustedFrom = date;
      } else {
        prices = [];
        adjustedFrom = null;
      }
    }
    if (point?.close != null && point.volume && krxCloseTime(date) === "15:30") prices.push(point.close);
    prior = point?.close ?? null;
  }
  return { prices: prices.slice(-radarHistoryLength), adjustedFrom };
}

async function currentUniverse(asOf: string, previous: RadarSnapshot, benchmarks: Parameters<typeof collectDatedRadarUniverse>[1]) {
  if (previous.universeAsOf === asOf) return null;
  try {
    const securities = await collectDatedRadarUniverse(asOf, benchmarks);
    for (const market of radarMarkets) {
      const count = securities.filter(row => row.market === market).length;
      const before = previous.rows.filter(row => row.market === market).length;
      if (count < Math.max(100, before * 0.9)) throw new Error(`${market} KRX 상장 목록 검증 범위 부족 · ${count}/${before}`);
    }
    if (new Set(securities.map(row => row.code)).size !== securities.length) throw new Error("KRX 상장 목록 중복");
    const known = new Map(previous.rows.map(row => [row.code, row]));
    return securities.map(({ code, name, market }): RadarRow => {
      const old = known.get(code);
      return old?.market === market ? { ...old, name } : {
        code, name, market, close: null, marketCap: null, turnover: null,
        metrics: { "1m": null, "3m": null, "52w": null },
      };
    });
  } catch (error) {
    console.log(`${asOf} KRX 상장 목록 확인 보류 · ${previous.universeAsOf} 목록 사용 · ${(error as Error).message}`);
    return null;
  }
}

export async function collectNaverStockRadar(asOf: string, previous: RadarSnapshot, refreshUniverseOnly = false): Promise<RadarSnapshot> {
  const [kospi, kosdaq] = await Promise.all(radarMarkets.map(market => fetchKrxDailyCloses(radarBenchmarkCodes[market], asOf, fetch, radarHistoryLength + 10)));
  const calendar = kospi.map(row => row.date);
  if (kosdaq.length !== calendar.length || kosdaq.some((row, index) => row.date !== calendar[index])) {
    throw new Error("코스피·코스닥 거래일 이력 불일치");
  }
  if (!calendar.includes(previous.asOf)) throw new Error("레이더 이전 검증 이력과 거래일 연결 실패");
  const days = asOf === previous.asOf ? [asOf] : calendar.filter(date => date > previous.asOf);
  const dates = calendar.filter(date => krxCloseTime(date) === "15:30").slice(-radarHistoryLength);
  const priorDates = dates.filter(date => date <= previous.asOf);
  if (!days.length || dates.length !== radarHistoryLength || dates.at(-1) !== asOf ||
      priorDates.some((date, index) => date !== previous.dates.at(index - priorDates.length))) {
    throw new Error("레이더 KRX 거래일 순서 불일치");
  }
  const refreshed = await currentUniverse(asOf, previous, {
    KOSPI: new Map(kospi.map(point => [point.date, point.close])),
    KOSDAQ: new Map(kosdaq.map(point => [point.date, point.close])),
  });
  if (refreshUniverseOnly && asOf === previous.asOf) {
    if (!refreshed) return previous;
    const savedRows = new Map(previous.rows.map(row => [row.code, row]));
    const sameListings = refreshed.length === savedRows.size && refreshed.every(({ code, name, market }) => {
      const row = savedRows.get(code);
      return row?.name === name && row.market === market;
    });
    if (sameListings) return { ...previous, universeAsOf: asOf };
  }
  const universe = refreshed ?? previous.rows;
  const storedCaps = await readMarketCaps().catch(() => null);
  const series: RadarSnapshot["series"] = {};
  const rows: RadarRow[] = [];
  const aboveSma20: NonNullable<RadarSnapshot["aboveSma20"]> = { KOSPI: { above: 0, eligible: 0 }, KOSDAQ: { above: 0, eligible: 0 } };
  const caps = new Map<string, unknown>();
  for (let i = 0; i < universe.length; i += 400) {
    const batch = universe.slice(i, i + 400);
    await Promise.all(Array.from({ length: Math.ceil(batch.length / 100) }, async (_, index) => {
      const quotes = await fetchNaverKrxStockBatch(batch.slice(index * 100, (index + 1) * 100).map(row => row.code)).catch(() => ({}));
      for (const [code, quote] of Object.entries(quotes)) caps.set(code, quote);
    }));
  }
  for (let i = 0; i < universe.length; i += 24) {
    await Promise.all(universe.slice(i, i + 24).map(async row => {
      const daily = await fetchKrxDailyObservations(row.code, asOf, fetch, days.length).catch(() => []);
      const latest = daily.find(day => day.date === asOf);
      const close = latest?.close ?? null;
      const savedCap = storedCaps?.asOf === asOf && storedCaps.closes[row.code] === close && storedCaps.securities?.[row.code]?.market === row.market
        ? storedCaps.values[row.code] : null;
      const marketCap = marketCapFromNaverListedShares(caps.get(row.code), { ...row, close }, asOf) ?? savedCap ?? null;
      const { prices, adjustedFrom } = extendRadarSeries(previous, row, days, new Map(daily.map(day => [day.date, day])), marketCap);
      if (prices.length >= 2) series[row.code] = { prices, adjustedFrom };
      const points = prices.map((price, index) => ({ date: dates[dates.length - prices.length + index], price }));
      const metrics = Object.fromEntries(Object.entries(radarPeriods).map(([period, length]) => [period, calculateRadarMetrics(points, length)])) as RadarRow["metrics"];
      const window = prices.slice(-20);
      if (window.length === 20) {
        aboveSma20[row.market].eligible++;
        if (window[19] > window.reduce((a, b) => a + b, 0) / 20) aboveSma20[row.market].above++;
      }
      rows.push({ ...row, close, turnover: latest?.turnover ?? null, metrics, marketCap });
    }));
    if ((i + 24) % 480 === 0) console.log(asOf, "네이버 KRX 종가", Math.min(i + 24, previous.rows.length), "/", universe.length);
  }
  if (rows.find(row => row.code === radarBenchmarkCodes.KOSPI)?.close !== kospi.at(-1)?.close ||
      rows.find(row => row.code === radarBenchmarkCodes.KOSDAQ)?.close !== kosdaq.at(-1)?.close) throw new Error("레이더 네이버 기준종목 종가 확인 실패");
  for (const market of radarMarkets) {
    const members = rows.filter(row => row.market === market);
    if (members.filter(row => row.close !== null).length < members.length * 0.9 || !members.some(row => row.metrics["52w"])) {
      throw new Error(asOf + " " + market + " 네이버 KRX 레이더 종가·52주 이력 부족");
    }
  }
  rows.sort((a, b) => a.code.localeCompare(b.code));
  return { ...previous, version: 2, asOf, fetchedAt: new Date().toISOString(), source: "NAVER_KRX_CLOSE",
    dates, rows, universeAsOf: refreshed ? asOf : previous.universeAsOf, series: Object.fromEntries(rows.filter(row => series[row.code]).map(row => [row.code, series[row.code]])), aboveSma20 };
}
