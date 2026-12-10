import { readKrxCashIndexPublication } from "./krx-cash-index-publication";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { disparity, disparitySeries } from "@/lib/market/series";
import { usCloseDate, usRefreshDate } from "@/lib/market/daily-close";

const markets = [
  { id: "kospi", name: "KOSPI", source: "KRX 정보데이터시스템", basis: "KRX 정규장 15:30 KST" },
  { id: "kosdaq", name: "KOSDAQ", source: "KRX 정보데이터시스템", basis: "KRX 정규장 15:30 KST" },
  { id: "nasdaq", name: "NASDAQ 종합지수", source: "Yahoo Finance ^IXIC", basis: "미국 정규장 종가 · 뉴욕 거래일 (ET)" },
  { id: "sp500", name: "S&P 500", source: "Yahoo Finance ^GSPC", basis: "미국 정규장 종가 · 뉴욕 거래일 (ET)" },
] as const;

type UsMarket = Extract<typeof markets[number], { id: "nasdaq" | "sp500" }>;

async function readUsDisparityPublication(market: UsMarket, completedClose: string) {
  const base = path.join(process.cwd(), "public", "data", "market-indicators-live", market.id);
  const [points, meta] = await Promise.all([
    readFile(base + ".json", "utf8").then(JSON.parse),
    readFile(base + ".meta.json", "utf8").then(JSON.parse),
  ]);
  if ((meta?.status !== "ok" && meta?.status !== "error") || meta.source !== market.source ||
      meta.basis !== market.basis || !Array.isArray(points)) throw new Error("invalid US publication");
  let previous = "";
  for (const point of points) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(point?.date) || point.date <= previous || !Number.isFinite(point.value) || point.value <= 0) {
      throw new Error("invalid US index point");
    }
    previous = point.date;
  }
  if (previous !== meta.asOf || previous > completedClose) throw new Error("inconsistent US index date");
  return { points: points as { date: string; value: number }[], asOf: previous, fetchedAt: meta.fetchedAt as string, status: meta.status };
}

export async function loadDisparityIndicators(now = new Date()) {
  const completedUsClose = usCloseDate(now);
  const expectedUsClose = usRefreshDate(now, 8);
  return Promise.all(markets.map(async market => {
    try {
      const isUs = market.id === "nasdaq" || market.id === "sp500";
      const publication = isUs
        ? { ...await readUsDisparityPublication(market, completedUsClose), source: market.source }
        : { ...await readKrxCashIndexPublication(market.id), status: "ok" };
      if (publication.points.length < 50) throw new Error("insufficient index history");
      // Disparity uses verified KRX regular-session closes, including the
      // exchange's official CSAT late close (user-authorized exception here only).
      const bars = publication.points.map(({ date, value }) => ({ date, close: value }));
      const closes = bars.map(bar => bar.close);
      const latest25 = disparity(closes, 25);
      const latest50 = disparity(closes, 50);
      const series50 = disparitySeries(bars, 50);
      const warning = isUs && publication.asOf < expectedUsClose
        ? expectedUsClose + " 종가 갱신 " + (publication.status === "error" ? "지연" : "대기") + " · 마지막으로 확인된 종가를 표시합니다."
        : null;
      return { ...market, basis: isUs ? market.basis : "KRX 정규장 종가 · 통상 15:30 KST, 수능일 16:30",
        source: publication.source, asOf: publication.asOf, fetchedAt: publication.fetchedAt,
        latest25, latest50, series50, error: false, warning };
    } catch {
      return { ...market, asOf: null, fetchedAt: null, latest25: null, latest50: null, series50: [], error: true, warning: null };
    }
  }));
}
