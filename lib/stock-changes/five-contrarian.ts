import { readFile } from "node:fs/promises";
import { atomicJson } from "@/lib/atomic-json";
import { readInvestorPublication } from "@/lib/sources/investor-flow-publication";
import { fiveSessionFlows, type ContrarianDay } from "./contrarian-history";
import { selectContrarian } from "./contrarian-buys";
import { recentSessions } from "./prices";
import { positive } from "./rank";
import { fiveSessionHistoryDirectory, readRecommendationHistory, type RecommendationHistory } from "./recommendation-history";
import type { RecommendationSide, ScoreDay } from "./recommendations";

const threshold = 8;
const path = "data/stock-changes/history/five-contrarian.json";
type Source = NonNullable<Awaited<ReturnType<typeof readInvestorPublication>>>;
type Weekly = Record<RecommendationSide, ContrarianDay>;
type Archive = Record<string, Weekly>;

export async function readFiveContrarian(): Promise<Archive> {
  try {
    const data = JSON.parse(await readFile(path, "utf8"));
    if (data.version !== 1 || data.period !== "5" || !data.days) throw new Error("5거래일 역발상 기록 오류");
    return data.days;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export function weeklySignals(archive: RecommendationHistory, previousPrices: ScoreDay["prices"],
  source: Source, backfill = false): Weekly {
  const { date, capturedAt } = archive;
  const dates = recentSessions(date, 6);
  if (archive.period !== "5" || dates[5] !== archive.previous) throw new Error("5거래일 비교일 불일치");
  const sessions = dates.slice(0, 5).reverse();
  const flows = fiveSessionFlows(source, date, capturedAt, sessions, backfill);
  function screen(side: RecommendationSide): ContrarianDay {
    let missing = 0;
    const candidates = archive.recommendations[side === "buy" ? "sell" : "buy"].flatMap(row => {
      const { code, close } = row.stock;
      const previous = previousPrices[code]?.[1];
      if (!positive(previous) || !positive(close)) {
        missing++;
        return [];
      }
      const change = (close / previous - 1) * 100;
      if ((side === "buy" ? -change : change) >= threshold - 1e-10 && !flows.has(code)) missing++;
      return [{ ...row, stock: { ...row.stock, change } }];
    });
    const { base } = selectContrarian(candidates, date, sessions, flows, side, threshold);
    return {
      date, capturedAt, version: 1, exchange: "KRX", priceTime: "15:30 KST", missing,
      reconstructed: backfill || archive.reconstructed,
      rows: base.map(({ candidate: { stock, rank, trend }, foreign, institution }) => ({
        code: stock.code, name: stock.name, rank, change: stock.change, rs: trend?.rs ?? null, institution, foreign,
      })),
    };
  }
  return { buy: screen("buy"), sell: screen("sell") };
}

export async function saveFiveContrarian(days: ReadonlyMap<string, Pick<ScoreDay, "prices">>,
  input?: Source, backfill = false) {
  const source = input ?? await readInvestorPublication();
  if (!source) throw new Error("5거래일 수급 원본 없음");
  const records = await readFiveContrarian();
  let changed = false;
  for (const date of days.keys()) {
    const archive = await readRecommendationHistory(date, fiveSessionHistoryDirectory);
    if (!archive) continue;
    const previous = days.get(archive.previous);
    if (!previous) continue;
    const saved = records[date];
    const same = saved?.buy.capturedAt === archive.capturedAt;
    if (same && !saved.buy.missing && !saved.sell.missing) continue;
    const next = weeklySignals(archive, previous.prices, source, backfill);
    if (same && next.buy.missing + next.sell.missing >= saved.buy.missing + saved.sell.missing) continue;
    records[date] = next;
    changed = true;
  }
  if (changed) await atomicJson(path, { version: 1, period: "5", days: records });
}
