import { krxCloseTime } from "@/config/market-calendar";
import { formatNumber, formatSigned, formatWhen } from "@/lib/format";
import type { readIndexBreadth } from "@/lib/sources/index-breadth";
import { tradingDay } from "./briefing";

export type ClosingInsight = { title: string; lines: string[] };

type ClosingReport = {
  type: "daily" | "weekly";
  period: { base: string; end: string };
  indices: readonly {
    id: string;
    error: string | null;
    percent: number | null;
    values: readonly { date: string; value: number | null }[];
  }[];
  sectors: readonly {
    universe: string;
    error: string | null;
    rows: readonly { name: string; total: number; valid: number; value: number | null }[];
    movers?: { total: number; up: number; down: number; flat: number; missing: number };
  }[];
  flows: readonly {
    universe: string;
    points: readonly { date: string; foreign: number | null; institution: number | null }[];
    updatedAt: string | null;
  }[];
  breadth?: Awaited<ReturnType<typeof readIndexBreadth>>;
};

const markets = [
  { id: "kospi", label: "코스피", universe: "kospi200", members: "코스피200", breadthKey: "KOSPI" },
  { id: "kosdaq", label: "코스닥", universe: "kosdaq150", members: "코스닥150", breadthKey: "KOSDAQ" },
] as const;

type Market = typeof markets[number];
const finite = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const formatCount = (value: number) => formatNumber(value, 0);
const percent = (value: number) => `${formatSigned(value)}%`;

function standardClose(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || krxCloseTime(date) !== "15:30") return false;
  const timestamp = Date.parse(date);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) return false;
  try {
    return tradingDay(date);
  } catch {
    return false;
  }
}

function marketChange(report: ClosingReport, market: Market) {
  const index = report.indices.find(row => row.id === market.id);
  if (!index || index.error || !finite(index.percent)) return null;
  const priced = [report.period.base, report.period.end].every(date =>
    index.values?.some(point => point.date === date && finite(point.value) && point.value > 0));
  return priced ? index.percent : null;
}

function dailyParticipation(report: ClosingReport, market: Market) {
  const move = marketChange(report, market);
  const movers = report.sectors.find(sector => sector.universe === market.universe && !sector.error)?.movers;
  const components = move === null ? [] : [`${market.label} ${percent(move)}`];
  if (!movers || ![movers.total, movers.up, movers.down, movers.flat, movers.missing].every(count)) return components.join(" · ");
  const eligible = movers.up + movers.down + movers.flat;
  if (eligible === 0 || eligible + movers.missing !== movers.total) return components.join(" · ");
  components.push(`${market.members} 상승 ${formatCount(movers.up)}·하락 ${formatCount(movers.down)}·보합 ${formatCount(movers.flat)} (${formatCount(eligible)}/${formatCount(movers.total)}종목 확인)`);
  const line = components.join(" · ");
  if (move !== null && move > 0 && movers.down > movers.up) return `${line}. 지수 상승에도 확인한 구성종목은 하락이 더 많았습니다.`;
  if (move !== null && move < 0 && movers.up > movers.down) return `${line}. 지수 하락에도 확인한 구성종목은 상승이 더 많았습니다.`;
  return line;
}

function marketBreadth(report: ClosingReport, market: Market) {
  const breadth = report.breadth;
  if (!breadth || breadth.asOf !== report.period.end || breadth.exchange !== "KRX" || breadth.priceBasis !== "KRX_REGULAR_CLOSE_1530" ||
      !(Date.parse(breadth.fetchedAt) >= Date.parse(`${breadth.asOf}T15:30:00+09:00`))) return "";
  const row = breadth.markets?.[market.breadthKey];
  if (!row || ![row.above, row.eligible, row.high, row.low, row.eligible52w].every(count) ||
      row.above > row.eligible || row.high + row.low > row.eligible52w) return "";
  const above = row.eligible > 0
    ? `20일선 위 ${formatNumber(row.above / row.eligible * 100, 1)}% (${formatCount(row.above)}/${formatCount(row.eligible)}종목)`
    : "";
  const extremes = row.eligible52w > 0
    ? `52주 신고가 ${formatCount(row.high)}·신저가 ${formatCount(row.low)} (${formatCount(row.eligible52w)}종목 비교)`
    : "";
  const metrics = [above, extremes].filter(Boolean);
  return metrics.length ? [market.label, ...metrics].join(" · ") : "";
}

function sectorSpread(report: ClosingReport, market: Market) {
  const sectors = report.sectors.find(sector => sector.universe === market.universe && !sector.error);
  const rows = (sectors?.rows ?? []).filter((row): row is typeof row & { value: number } =>
    finite(row.value) && count(row.valid) && count(row.total) && row.valid >= 2 && row.total >= row.valid)
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, "ko"));
  const strongest = rows[0], weakest = rows.at(-1);
  if (!strongest || !weakest || strongest.value === weakest.value) return "";
  const label = (row: typeof strongest) => `${row.name} ${percent(row.value)} (${formatCount(row.valid)}/${formatCount(row.total)}종목)`;
  return `${market.members} · 상위 ${label(strongest)} · 하위 ${label(weakest)} · 격차 ${formatNumber(strongest.value - weakest.value)}%p`;
}

function dailyFlow(report: ClosingReport, market: Market) {
  const flow = report.flows.find(row => row.universe === market.universe);
  const point = flow?.points.find(row => row.date === report.period.end);
  if (!point) return "";
  const components = ([
    ["외국인", point.foreign],
    ["기관", point.institution],
  ] as const).flatMap(([label, value]) => finite(value)
    ? [`${label} ${formatSigned(value / 100_000_000, 1)}억 원`]
    : []);
  if (!components.length) return "";
  if (flow?.updatedAt && Number.isFinite(Date.parse(flow.updatedAt))) {
    components.push(`원본 갱신 ${formatWhen(flow.updatedAt)} KST`);
  }
  return [`${market.label} 시장`, ...components].join(" · ");
}

export function summarizeClosingBriefing(report: ClosingReport): ClosingInsight[] {
  if (report.type !== "daily") return [];
  const { base, end } = report.period;
  const priceComparable = base < end && standardClose(base) && standardClose(end);
  const insights: ClosingInsight[] = [];
  if (priceComparable) {
    const prices = [
      { title: "지수와 당일 종목 흐름", lines: markets.map(market => dailyParticipation(report, market)).filter(Boolean) },
      { title: "보통주 20일선과 52주 신고가·신저가", lines: markets.map(market => marketBreadth(report, market)).filter(Boolean) },
      { title: "섹터 강약 · 동일가중 · 2종목 이상", lines: markets.map(market => sectorSpread(report, market)).filter(Boolean) },
    ];
    insights.push(...prices.filter(insight => insight.lines.length > 0));
  }
  const flows = markets.map(market => dailyFlow(report, market)).filter(Boolean);
  if (flows.length) insights.push({ title: "투자자 순매수 · KRX·NXT 합산", lines: flows });
  return insights;
}
