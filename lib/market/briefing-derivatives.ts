import { krxCloseTime } from "@/config/market-calendar";
import { formatNumber, formatSigned } from "@/lib/format";
import type { LiquidityPublication, PublishedSeries } from "@/lib/sources/market-liquidity-publication";
import type { resolvePeriod } from "./briefing";
import type { BriefingMetric } from "./briefing-funding";
import type { Point } from "./market-liquidity";

type DerivativesPublication = Pick<LiquidityPublication, "derivativeSession" | "volatility" | "putCall" | "foreign">;
type Period = Pick<ReturnType<typeof resolvePeriod>, "start" | "end" | "base" | "days">;

export function summarizeBriefingDerivatives(publication: DerivativesPublication | null, period: Period, now: Date): BriefingMetric[] {
  const source = publication?.derivativeSession === "KRX_DAY" ? publication : null;
  const { end, base, days } = period;

  function observe(series: PublishedSeries<Point> | undefined, date: string) {
    if (!series || krxCloseTime(date) !== "15:30") return null;
    const collected = Date.parse(series.collectedAt);
    const sessionClose = Date.parse(`${date}T15:45:00+09:00`);
    if (!(collected >= sessionClose && collected <= now.getTime())) return null;
    const point = series.value.find(row => row.date === date);
    return point && Number.isFinite(point.value) ? { value: point.value, collectedAt: series.collectedAt } : null;
  }

  function indexMetric(label: string, basis: string, series: PublishedSeries<Point> | undefined, unit: string, inclusiveZero = false): BriefingMetric {
    const current = observe(series, end);
    const previous = observe(series, base);
    const valid = (value: number) => value > 0 || (inclusiveZero && value === 0);
    if (!current || !valid(current.value)) return { label, value: null, basis, comparison: null, collectedAt: null };
    const comparison = previous && valid(previous.value) && base < end
      ? `${base} 대비 ${formatSigned(current.value - previous.value)}${unit}` : null;
    return { label, value: `${formatNumber(current.value)}${unit}`, basis, comparison, collectedAt: current.collectedAt };
  }

  const observed = days.flatMap(date => {
    const point = observe(source?.foreign, date);
    return point && Number.isSafeInteger(point.value) ? [point] : [];
  });
  const complete = observed.length > 0 && observed.length === days.length;
  const net = complete ? observed.reduce((total, row) => total + row.value, 0) : null;
  const contracts = net !== null && Number.isSafeInteger(net) ? net : null;
  const dates = days.length > 1 ? `${days[0]} ~ ${end} · ${days.length}거래일 합계` : end;
  const volatilityBasis = krxCloseTime(end) === "15:30" ? "KRX 15:45 KST" : "KRX 특별 운영일";
  return [
    indexMetric("V-KOSPI 200", `${end} · ${volatilityBasis}`, source?.volatility, "p"),
    indexMetric("코스피200 옵션 풋/콜 거래량 비율", `${end} · KRX 주간 정규장`, source?.putCall, "배", true),
    {
      label: "코스피200 선물 외국인 순매수",
      value: contracts === null ? null : `${formatSigned(contracts, 0)}계약`,
      basis: `${dates} · KRX 주간 정규장`,
      comparison: null,
      collectedAt: contracts === null ? null : observed[0]?.collectedAt ?? null,
    },
  ];
}
