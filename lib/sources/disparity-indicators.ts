import { isKrxCashIndexSource } from "@/lib/sources/naver-cash-index";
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

export async function loadDisparityIndicators(now = new Date()) {
  const completedUsClose = usCloseDate(now);
  const expectedUsClose = usRefreshDate(now, 8);
  return Promise.all(markets.map(async market => {
    const isUs = market.id === "nasdaq" || market.id === "sp500";
    try {
      const dir = path.join(process.cwd(), "public", "data", "market-indicators-live");
      const [raw, metaRaw] = await Promise.all([
        readFile(path.join(dir, `${market.id}.json`), "utf8"),
        readFile(path.join(dir, `${market.id}.meta.json`), "utf8"),
      ]);
      const points: unknown = JSON.parse(raw);
      const meta = JSON.parse(metaRaw);
      if ((meta.status !== "ok" && !(isUs && meta.status === "error"))
        || (isUs ? meta.source !== market.source : !isKrxCashIndexSource(meta.source))
        || meta.basis !== (isUs ? market.basis : `KRX 정규장 ${meta.asOf === "2026-11-19" ? "16:30" : "15:30"} KST`)
        || !Array.isArray(points) || points.length < 50) throw new Error("invalid publication");
      let previous = "";
      const bars = points.map((point: { date: string; value: number }) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(point.date) || point.date <= previous || !Number.isFinite(point.value) || point.value <= 0) throw new Error("invalid point");
        previous = point.date;
        return { date: point.date, close: point.value };
      });
      if (previous !== meta.asOf || (isUs && previous > completedUsClose)) throw new Error("inconsistent date");
      const closes = bars.map(bar => bar.close);
      const warning = isUs && previous < expectedUsClose
        ? `${expectedUsClose} 종가 갱신 ${meta.status === "error" ? "지연" : "대기"} · 마지막으로 확인된 종가를 표시합니다.`
        : null;
      return { ...market, source: meta.source as string, basis: meta.basis as string, asOf: previous, fetchedAt: meta.fetchedAt as string, latest25: disparity(closes, 25), latest50: disparity(closes, 50), series50: disparitySeries(bars, 50), error: false, warning };
    } catch {
      return { ...market, asOf: null, fetchedAt: null, latest25: null, latest50: null, series50: [], error: true, warning: null };
    }
  }));
}
