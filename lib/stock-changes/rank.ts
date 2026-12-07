import { radarPeriods } from "@/lib/stock-radar/model";

export const groupLabels = {
  price: "가격·추세", activity: "거래활동", flow: "수급·ETF", short: "공매도·대차",
  company: "공시·실적·밸류에이션", risk: "시장경보", overseas: "해외 프록시",
} as const;
export type Group = keyof typeof groupLabels;
export type Direction = "up" | "down" | "neutral";
export type ScoreSource = "price" | "activity" | "flow" | "short" | "lending" | "ownership" | "estimates" | "financials" | "cashflow" | "overseas";
export type Signal = {
  group: Group; label: string; detail: string; date: string; observedAt?: string;
  direction: Direction; points: number; href: string; scoreSource?: ScoreSource;
};
export type Stock = {
  code: string; name: string; market: "KOSPI" | "KOSDAQ"; sector?: string;
  close?: number; previous?: number; reference?: number; turnover?: number;
  history?: number[]; priorTurnovers?: number[];
};
export type MinerviniEvidence = {
  date: string; observedAt: string; score: number; rs: number; vcp: boolean;
};
export type RankedStock = Pick<Stock, "code" | "name" | "market" | "sector" | "close" | "turnover"> & {
  rank: number; score: number; groupCount: number; change: number | null; benchmark: number | null; signals: Signal[];
  minervini?: MinerviniEvidence;
};

export const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
export const positive = (value: unknown): value is number => finite(value) && value > 0;
export const codePattern = /^[0-9A-Z]{6}$/;
export const sign = (value: number): Direction => value > 0 ? "up" : value < 0 ? "down" : "neutral";
export const signed = (value: number, unit = "%") => `${value > 0 ? "+" : ""}${value.toFixed(2)}${unit}`;
export const percent = (value: number, base: number) => (value / base - 1) * 100;
export function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const caps: Record<Group, number> = { price: 24, activity: 15, flow: 18, short: 15, company: 22, risk: 15, overseas: 10 };

export function priceChange(stock: Stock) {
  if (!positive(stock.close) || !positive(stock.previous) || (stock.reference != null && stock.reference !== stock.previous)) return null;
  const change = percent(stock.close, stock.previous);
  return Math.abs(change) > 30.1 ? null : change;
}

export function turnoverSignal(stock: Pick<Stock, "turnover" | "priorTurnovers">, date: string, change: number | null): Signal | null {
  const turnover = stock.turnover, prior = stock.priorTurnovers ?? [];
  if (!positive(turnover) || turnover < 1e9 || prior.length < 2) return null;
  const usual = median(prior);
  const multiple = turnover / usual;
  if (!positive(usual) || multiple < 1.8) return null;
  return { group: "activity", scoreSource: "activity", label: "거래대금 확대",
    detail: `직전 ${prior.length}거래일 거래대금 중앙값의 ${multiple.toFixed(1)}배`,
    direction: sign(change ?? 0), points: Math.min(15, 5 + 3 * multiple), date, href: "/market-live" };
}

function priceSignals(stock: Stock, date: string, change: number | null, benchmark: number | null, benchmarkName: string): Signal[] {
  const signals: Signal[] = [];
  const history = stock.history ?? [];
  const add = (group: Group, label: string, detail: string, direction: Direction, points: number, href: string) =>
    signals.push({ group, label, detail, direction, points, date, href, scoreSource: "price" });
  if (change != null && benchmark != null) {
    const excess = change - benchmark;
    const recent = history.slice(-21);
    const typicalMoves = recent.slice(1).map((close, i) => Math.abs(percent(close, recent[i])));
    const hurdle = Math.max(2.5, typicalMoves.length >= 10 ? median(typicalMoves) * 1.8 : 2.5);
    if (Math.abs(excess) >= hurdle) {
      add("price", excess > 0 ? "상대 강세" : "상대 약세",
        `주가 ${signed(change)} · ${benchmarkName} 중앙값 ${signed(benchmark)} · 차이 ${signed(excess, "%p")}`,
        sign(excess), Math.min(18, 6 + 4 * Math.abs(excess) / hurdle), "/valuation/sectors");
    }
  }
  if (positive(stock.close) && change != null) {
    for (const [days, label, points] of [[radarPeriods["52w"], "52주", 17], [radarPeriods["3m"], "3개월", 13], [radarPeriods["1m"], "1개월", 9]] as const) {
      if (history.length < days) continue;
      const window = history.slice(-days);
      const high = Math.max(...window), low = Math.min(...window);
      if (stock.close > high || stock.close < low) {
        const up = stock.close > high;
        add("price", `${label} 종가 ${up ? "신고가" : "신저가"}`, `직전 ${up ? "고점" : "저점"} 대비 ${signed(percent(stock.close, up ? high : low))}`,
          up ? "up" : "down", points, "/stock-radar");
        break;
      }
    }
    if (history.length >= 20) {
      const oldMean = history.slice(-20).reduce((a, b) => a + b, 0) / 20;
      const newMean = oldMean + (stock.close - history.at(-20)!) / 20;
      const before = history.at(-1)! - oldMean, after = stock.close - newMean;
      if (before * after < 0 && Math.abs(after / newMean) >= 0.005) {
        add("price", `20일선 ${after > 0 ? "상향 돌파" : "하향 이탈"}`, `종가의 이동평균 이격 ${signed(percent(stock.close, newMean))}`, sign(after), 8, "/stock-radar");
      }
    }
  }
  const activity = turnoverSignal(stock, date, change);
  if (activity) signals.push(activity);
  return signals;
}

export function rankStocks(stocks: Stock[], date: string, extra: ReadonlyMap<string, Signal[]>): RankedStock[] {
  const changes = new Map(stocks.map(stock => [stock.code, priceChange(stock)]));
  const peerGroups = new Map<string, { code: string; change: number }[]>();
  for (const stock of stocks) {
    const change = changes.get(stock.code);
    if (change == null) continue;
    for (const key of [stock.market, ...(stock.sector ? [`${stock.market}:${stock.sector}`] : [])]) {
      const peers = peerGroups.get(key) ?? [];
      if (!peerGroups.has(key)) peerGroups.set(key, peers);
      peers.push({ code: stock.code, change });
    }
  }
  const peers = new Map([...peerGroups].map(([key, group]) => [key, group.sort((a, b) => a.change - b.change)]));
  function benchmarkFor(key: string, code: string, minimum: number) {
    const group = peers.get(key) ?? [];
    const self = group.findIndex(row => row.code === code);
    const length = group.length - Number(self >= 0);
    if (length < minimum) return null;
    const valueAt = (index: number) => group[index + Number(self >= 0 && self <= index)].change;
    const middle = Math.floor(length / 2);
    return length % 2 ? valueAt(middle) : (valueAt(middle - 1) + valueAt(middle)) / 2;
  }
  return stocks.flatMap(stock => {
    const change = changes.get(stock.code) ?? null;
    const sector = stock.sector ? benchmarkFor(`${stock.market}:${stock.sector}`, stock.code, 4) : null;
    const benchmark = sector ?? benchmarkFor(stock.market, stock.code, 20);
    const grouped = new Map<Group, Signal[]>();
    const peerLabel = sector != null ? `${stock.sector} 비교 종목` : `${stock.market} 비교 종목`;
    const all = [...priceSignals(stock, date, change, benchmark, peerLabel), ...(extra.get(stock.code) ?? [])];
    for (const signal of all.sort((a, b) => b.points - a.points || a.label.localeCompare(b.label, "ko"))) {
      if (!positive(signal.points)) continue;
      const list = grouped.get(signal.group) ?? [];
      if (!grouped.has(signal.group)) grouped.set(signal.group, list);
      if (!list.some(item => item.label === signal.label)) list.push(signal);
    }
    if (!grouped.size) return [];
    // Correlated observations from one family add less than an independent signal.
    const score = [...grouped].reduce((sum, [group, list]) =>
      sum + Math.min(caps[group], list[0].points + (list[1]?.points ?? 0) * 0.25), 0)
      + Math.min(12, (grouped.size - 1) * 3);
    const { code, name, market, sector: sectorName, close, turnover } = stock;
    const display = { code, name, market, sector: sectorName, close, turnover };
    return [{ ...display, rank: 0, score: Math.min(100, Math.round(score * 10) / 10), groupCount: grouped.size, change, benchmark,
      signals: [...grouped.values()].flat().concat(all.filter(signal => signal.points === 0)).sort((a, b) => b.points - a.points) }];
  }).sort((a, b) => b.score - a.score || b.groupCount - a.groupCount || a.code.localeCompare(b.code))
    .map((row, i) => ({ ...row, rank: i + 1 }));
}
