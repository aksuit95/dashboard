import type { IndicatorData } from "./indicator-chart";

export type Preliminary = {
  unit: "USD";
  exports: { fetchedAt: string; rows: Record<string, Record<string, number>> };
};

export const periods = { "10": "1~10일", "20": "1~20일", end: "1~말일" };
export type Cut = keyof typeof periods;
export const cutoff = (date: string): Cut => Number(date.slice(-2)) > 20 ? "end" : date.slice(-2) as Cut;

export function preliminaryView(snapshot: Preliminary, item: string, choice?: Cut) {
  const dates = Object.keys(snapshot.exports.rows).sort();
  if (snapshot.unit !== "USD" || !dates.length) throw new Error("잠정치 원자료 오류");
  const cut = choice ?? cutoff(dates.at(-1)!);
  const items = Object.keys(snapshot.exports.rows[dates[0]]);
  const points = dates.filter(date => cutoff(date) === cut).map(date => ({
    date, month: date.slice(0, 7),
    exports: snapshot.exports.rows[date][item] ?? null,
    imports: null,
  }));
  const values = points.flatMap(row => row.exports == null ? [] : [{ date: row.date, value: row.exports / 1e8 }]);
  const series: Record<string, IndicatorData> = {
    exports: { points: values, meta: {
      status: "ok", source: "관세청 주요품목별 수출 잠정치", basis: item + " · " + periods[cut] + " 누계",
      fetchedAt: snapshot.exports.fetchedAt,
      asOf: values.at(-1)?.date, coverageStart: values[0]?.date,
    } },
  };
  return { points, items, cut, series, latest: points.at(-1)?.date };
}
