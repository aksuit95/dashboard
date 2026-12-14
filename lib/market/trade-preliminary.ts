import type { IndicatorData } from "./indicator-chart";
import { tradeBalance } from "./korea-trade-items";

export const flows = ["exports", "imports"] as const;
export type Preliminary = {
  unit: "USD";
} & Partial<Record<typeof flows[number], { fetchedAt: string; rows: Record<string, Record<string, number>> }>>;

export const periods = { "10": "1~10일", "20": "1~20일", end: "1~말일" };
export type Cut = keyof typeof periods;
export const cutoff = (date: string): Cut => Number(date.slice(-2)) > 20 ? "end" : date.slice(-2) as Cut;

export function preliminaryView(snapshot: Preliminary, item: string, choice?: Cut) {
  const dates = [...new Set(flows.flatMap(flow => Object.keys(snapshot[flow]?.rows ?? {})))].sort();
  if (snapshot.unit !== "USD" || !dates.length) throw new Error("잠정치 원자료 오류");
  const cut = choice ?? cutoff(dates.at(-1)!);
  const items = [...new Set(flows.flatMap(flow => Object.keys(Object.values(snapshot[flow]?.rows ?? {})[0] ?? {})))];
  const points = dates.filter(date => cutoff(date) === cut).map(date => ({
    date, month: date.slice(0, 7),
    exports: snapshot.exports?.rows[date]?.[item] ?? null,
    imports: snapshot.imports?.rows[date]?.[item] ?? null,
  }));
  const series: Record<string, IndicatorData> = {};
  for (const id of [...flows, "balance"] as const) {
    const values = points.flatMap(row => {
      const usd = id === "balance" ? tradeBalance(row) : row[id];
      return usd == null ? [] : [{ date: row.date, value: usd / 1e8 }];
    });
    if (!values.length) continue;
    series[id] = { points: values, meta: {
      status: "ok", source: "관세청 주요품목별 잠정치", basis: item + " · " + periods[cut] + " 누계",
      fetchedAt: snapshot[id === "imports" ? "imports" : "exports"]?.fetchedAt,
      asOf: values.at(-1)?.date, coverageStart: values[0].date,
    } };
  }
  return { points, items, cut, series, latest: points.at(-1)?.date };
}
