import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { atomicJson } from "@/lib/atomic-json";
import { readInvestorPublication } from "@/lib/sources/investor-flow-publication";
import type { TossStockFlow } from "@/lib/sources/toss-investor-flow";
import { contrarianBuys, type FlowPoint } from "./contrarian-buys";
import { recentSessions } from "./prices";
import { readRecommendationHistory } from "./recommendation-history";

const file = (date: string) => `data/stock-changes/history/contrarian/${date}.json`;
type PickRow = {
  code: string; name: string; rank: number; change: number; rs: number | null;
  institution: number; foreign: number;
};
export type ContrarianDay = {
  version: 1; date: string; capturedAt: string; reconstructed: boolean;
  exchange: "KRX"; priceTime: "15:30 KST"; missing: number; rows: PickRow[];
};

export async function readContrarian(date: string, capturedAt?: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  try {
    const day: ContrarianDay = JSON.parse(await readFile(file(date), "utf8"));
    return day.version === 1 && day.date === date && day.exchange === "KRX" && day.priceTime === "15:30 KST" &&
      (!capturedAt || day.capturedAt === capturedAt) && Array.isArray(day.rows) ? day : null;
  } catch { return null; }
}

export function fiveSessionFlows(source: NonNullable<Awaited<ReturnType<typeof readInvestorPublication>>>,
  date: string, capturedAt: string, sessions: string[], replay = false) {
  const flows = new Map<string, FlowPoint[]>();
  // Historical reconstructions can use an archived series truncated at the signal date.
  const snapshots = replay ? [...source.snapshots].sort((a, b) => a.as_of.localeCompare(b.as_of)) : source.snapshots;
  for (const s of snapshots) {
    if ((replay ? s.as_of < date : s.as_of !== date) || s.view !== "stocks" || !s.toss || s.error) continue;
    const data: TossStockFlow = JSON.parse(s.tossEncoding ? gunzipSync(Buffer.from(s.toss, "base64")).toString("utf8") : s.toss);
    if (data.asOf !== s.as_of || data.membershipBasis !== "INDEX_CONSTITUENTS_AS_OF" ||
        (!replay && !(Date.parse(data.collectedAt) <= Date.parse(capturedAt)))) continue;
    for (const stock of data.rows) {
      if (flows.has(stock.code)) continue;
      const points = (replay ? stock.points.filter(p => p.date <= date) : stock.points).slice(-5);
      if (!stock.error && points.length === 5 && points.every((p,i) => p.date === sessions[i] &&
        Number.isFinite(p.institution) && Number.isFinite(p.foreign))) flows.set(stock.code, points);
    }
  }
  return flows;
}

export async function saveContrarian(dates: string[], backfill = false) {
  const source = await readInvestorPublication();
  if (!source) throw new Error("역발상 매수 수급 원본 없음");
  for (const date of new Set(dates)) {
    const archive = await readRecommendationHistory(date);
    if (!archive) continue;
    const { capturedAt, recommendations: { sell } } = archive;
    const existing = await readContrarian(date, capturedAt);
    if (existing && !existing.missing) continue;
    const sessions = recentSessions(date, 5).reverse();
    const flows = fiveSessionFlows(source, date, capturedAt, sessions);
    const { base } = contrarianBuys(sell, date, sessions, flows);
    const missing = sell.filter(r => r.stock.change !== null && r.stock.change <= -4 + 1e-10 && !flows.has(r.stock.code)).length;
    if (existing && existing.missing <= missing) continue;
    const day: ContrarianDay = {
      version: 1, date, capturedAt, exchange: "KRX", priceTime: "15:30 KST", missing,
      reconstructed: backfill || archive.reconstructed || Boolean(existing?.reconstructed),
      rows: base.map(({ candidate: { stock, rank, trend }, foreign, institution }) => ({
        code: stock.code, name: stock.name, rank, change: stock.change!, rs: trend?.rs ?? null, institution, foreign,
      })),
    };
    await atomicJson(file(date), day);
    console.log(date, "역발상 매수", day.rows.length, "수급 미확인", missing);
  }
}
