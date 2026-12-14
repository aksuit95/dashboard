import type { IndicatorData, IndicatorDefinition } from "./indicator-chart";

export type TradeMonth = { month: string; exports: number; imports: number };
export const customsTradeSource = "https://www.data.go.kr/data/15101609/openapi.do";
const tradeSources = new Map([
  ["관세청 품목별 수출입실적 · 전체 총계", { label: "관세청 API", url: customsTradeSource }],
  ["관세청 · 한국은행 ECOS 901Y118", { label: "관세청 · ECOS", url: "https://ecos.bok.or.kr/" }],
]);

export function tradeSourceDetails(source: string | undefined) {
  return source ? tradeSources.get(source) : undefined;
}

export const tradeIndicators: IndicatorDefinition[] = [
  { id: "exports", label: "한국 수출", color: "#fbb073" },
  { id: "imports", label: "한국 수입", color: "#e998fa" },
  { id: "balance", label: "무역수지", color: "#fde047" },
].map(item => ({
  ...item, calendar: "monthly", unit: "억 달러", axis: "right",
  rawGroup: item.id === "balance" ? "balance" : "trade",
  change: item.id === "balance" ? "absolute" : "return",
  differenceUnit: item.id === "balance" ? "억 달러" : null,
  sourceUrl: customsTradeSource,
}));

export function tradeSeries(snapshot: { points: TradeMonth[]; fetchedAt: string; source: string; unit: string }): Record<string, IndicatorData> {
  if (snapshot.unit !== "USD" || !tradeSourceDetails(snapshot.source) || !snapshot.points.length
    || !Number.isFinite(Date.parse(snapshot.fetchedAt))) throw new Error("수출입 자료 확인 필요");
  let previous = 0;
  const rows = snapshot.points.map(row => {
    const [year, month] = row.month.split("-").map(Number);
    const serial = year * 12 + month;
    if (!/^20\d{2}-(0[1-9]|1[012])$/.test(row.month) || (previous && serial !== previous + 1)
      || ![row.exports, row.imports].every(value => Number.isFinite(value) && value > 0)) {
      throw new Error("수출입 월별 자료 오류");
    }
    previous = serial;
    // Month end is a chart coordinate, not a release date.
    return { ...row, date: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) };
  });
  return Object.fromEntries(tradeIndicators.map(({ id }) => {
    const points = rows.map(({ date, exports, imports }) => {
      const usd = id === "balance" ? exports - imports : id === "exports" ? exports : imports;
      return { date, value: usd / 1e8 };
    });
    return [id, { points, meta: {
      status: "ok", source: snapshot.source, fetchedAt: snapshot.fetchedAt,
      basis: "한국 · 전 세계 상품 교역액 · 월간" + (id === "balance" ? " (수출 − 수입)" : ""),
      asOf: snapshot.points.at(-1)?.month, coverageStart: snapshot.points[0]?.month,
    } }];
  }));
}
