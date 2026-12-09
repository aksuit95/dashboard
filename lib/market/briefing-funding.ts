import { formatNumber, formatSigned } from "@/lib/format";
import type { KofiaPublication, PublishedSeries } from "@/lib/sources/market-liquidity-publication";

export type BriefingMetric = {
  label: string;
  value: string | null;
  basis: string | null;
  comparison: string | null;
  collectedAt: string | null;
};

function balanceMetric<T extends { date: string }>(
  label: string,
  series: PublishedSeries<T> | undefined,
  amount: (point: T) => number,
  through: string,
  now: Date,
): BriefingMetric {
  if (!series || !(Date.parse(series.collectedAt) <= now.getTime())) {
    return { label, value: null, basis: null, comparison: null, collectedAt: null };
  }
  const latest = series.value.filter(point => point.date <= through).slice(-2);
  const point = latest.at(-1);
  if (!point) return { label, value: null, basis: null, comparison: null, collectedAt: null };

  const previous = latest.length === 2 ? latest[0] : null;
  const comparison = previous ? `${previous.date} 대비 ${formatSigned((amount(point) - amount(previous)) / 100_000_000, 0)}억 원` : null;
  return {
    label,
    value: `${formatNumber(amount(point) / 1_000_000_000_000)}조 원`,
    basis: point.date,
    comparison,
    collectedAt: series.collectedAt,
  };
}

export function summarizeBriefingFunding(
  dedicated: KofiaPublication | null,
  bundled: KofiaPublication | null,
  through: string,
  now: Date,
): BriefingMetric[] {
  const candidates = [dedicated, bundled].map(publication => [
    balanceMetric("투자자예탁금", publication?.balance, row => row.deposits, through, now),
    balanceMetric("신용융자잔고", publication?.loans, row => row.total, through, now),
  ]);
  return candidates[0].map((primary, i) => freshestBriefingMetric(primary, [candidates[1][i]]));
}

export function freshestBriefingMetric(primary: BriefingMetric, alternatives: BriefingMetric[]): BriefingMetric {
  return [primary, ...alternatives].filter(metric => metric.value !== null).sort((a, b) =>
    (b.basis ?? "").localeCompare(a.basis ?? "") || Date.parse(b.collectedAt ?? "") - Date.parse(a.collectedAt ?? ""),
  )[0] ?? primary;
}
