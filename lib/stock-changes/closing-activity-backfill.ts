import { readFileSync } from "node:fs";
import { krxCloseTime } from "@/config/market-calendar";
import { codePattern } from "./rank";

export const closingActivityBackfillPath = "data/stock-changes/closing-activity-backfill.json";
export const closingActivityBackfillSource = "DAUM_DAILY_KRX_REGULAR";

export type ClosingActivityBackfill = {
  version: 1;
  exchange: "KRX";
  priceTime: "15:30 KST";
  source: typeof closingActivityBackfillSource;
  collectedAt: string;
  volumeCheckedDates: string[];
  sessions: { date: string; rows: Record<string, [price: number, volume: number, turnover: number]> }[];
};

let published: ClosingActivityBackfill | null | undefined;

function readBackfill() {
  if (published !== undefined) return published;
  try {
    const data = JSON.parse(readFileSync(closingActivityBackfillPath, "utf8")) as ClosingActivityBackfill;
    const collectedAt = Date.parse(data.collectedAt);
    if (data.version !== 1 || data.exchange !== "KRX" || data.priceTime !== "15:30 KST" ||
        data.source !== closingActivityBackfillSource || !Number.isFinite(collectedAt) ||
        !Array.isArray(data.sessions) || !Array.isArray(data.volumeCheckedDates) || new Set(data.volumeCheckedDates).size < 2) return published = null;
    const dates = new Set(data.sessions.map(day => day.date));
    if (dates.size !== data.sessions.length || data.volumeCheckedDates.some(date => !dates.has(date)) ||
        data.sessions.some(day => !/^\d{4}-\d{2}-\d{2}$/.test(day.date) || krxCloseTime(day.date) !== "15:30" ||
          Date.parse(`${day.date}T15:30:00+09:00`) > collectedAt || !day.rows ||
          Object.entries(day.rows).some(([code, row]) => !codePattern.test(code) || !Array.isArray(row) || row.length !== 3 ||
            row.some(value => !Number.isSafeInteger(value) || value <= 0)))) return published = null;
    return published = data;
  } catch { return published = null; }
}

export function backfilledClosingActivity(date: string, now: Date) {
  const data = readBackfill();
  if (!data || Date.parse(data.collectedAt) > now.getTime()) return null;
  const day = data.sessions.find(row => row.date === date);
  if (!day) return null;
  return {
    date, collectedAt: data.collectedAt,
    stocks: Object.entries(day.rows).map(([code, [price, volume, turnover]]) => ({ code, price, volume, turnover })),
  };
}
