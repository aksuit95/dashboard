import { shiftDate, localDate } from "@/lib/market/market-hours";
import { financialPath, readFinancialPublication } from "@/lib/financials/source";
import type { Snapshot } from "@/lib/events/refresh";
import type { AnnualHistory } from "@/lib/valuation/annual-estimates";
import { dartReportUrl } from "@/lib/value-investing/model";
import { readValueBoard } from "@/lib/value-investing/board";
import { finite, sign, signed } from "./rank";
import { observed, readJson, type SignalScope } from "./flows";
import type { SourceStatus } from "./prices";

type Pension = { version: number; collectedAt: string; rows: {
  id: string; code: string; filedAt: string; type: string; report: string; corrected: boolean;
  changeRate: number | null; detailPending: boolean;
}[] };
type Alerts = { schema_version: string; observed_at: string; alerts: Record<string, string[]> };

export async function disclosureSignals({ dates, now, add }: SignalScope): Promise<SourceStatus[]> {
  const [snapshot, pension, alerts] = await Promise.all([
    readJson<Snapshot>("data/events/board.json"), readJson<Pension>("data/pension/board.json"),
    readJson<Alerts>("data/market_alerts.json"),
  ]);
  const today = localDate(now.getTime()), start = dates.at(-1)!;
  const dart = snapshot?.feeds?.dart, dartStamp = dart?.updatedAt ?? undefined;
  const dartDay = dartStamp && observed(dartStamp, now) ? localDate(Date.parse(dartStamp)) : null;
  const dartReady = Boolean(dartDay && dartDay >= start && !dart?.error);
  if (dartReady) for (const event of dart?.events ?? []) {
    const code = /^dart-([A-Z0-9]{6})-(?:notice|ir)$/.exec(event.id)?.[1];
    if (!code || event.country !== "KR" || event.sourceName !== "DART" || event.tentative || event.date < today || event.date > shiftDate(today, 3)) continue;
    if (event.time && Date.parse(`${event.date}T${event.time}:00+09:00`) < now.getTime()) continue;
    add(code, { group: "company", label: "실적 발표·설명회 예정", detail: `${event.title}${event.time ? ` · ${event.time} KST` : " · 시각 미공표"}`,
      date: event.date, href: "/events?country=kr", direction: "neutral", points: event.date === today ? 15 : 10 });
  }
  const pensionDay = pension?.version === 1 && observed(pension.collectedAt, now) ? localDate(Date.parse(pension.collectedAt)) : null;
  const pensionReady = Boolean(pensionDay && pensionDay >= start && Array.isArray(pension?.rows));
  if (pensionReady) {
    const rows = new Set<string>();
    for (const row of [...pension!.rows].sort((a, b) => b.id.localeCompare(a.id))) {
      if (row.filedAt < start || row.filedAt > today || row.detailPending || !/^\d{14}$/.test(row.id) ||
          !finite(row.changeRate) || Math.abs(row.changeRate) < 0.3 || rows.has(`${row.code}:${row.type}`)) continue;
      rows.add(`${row.code}:${row.type}`);
      add(row.code, { group: "company", label: row.corrected ? "지분 변동 정정 공시" : "주요주주·임원 지분 변동 공시",
        scoreSource: "ownership",
        date: row.filedAt, detail: `${row.report} · 보유 비율 ${signed(row.changeRate, "%p")}`,
        href: dartReportUrl(row.id), direction: sign(row.changeRate), points: Math.min(17, 8 + 3 * Math.abs(row.changeRate)) });
    }
  }
  const alertDay = alerts?.schema_version === "market-alerts.v2" && observed(alerts.observed_at, now) ? localDate(Date.parse(alerts.observed_at)) : null;
  const alertsReady = Boolean(alertDay && alertDay >= dates[0]);
  if (alertsReady) for (const [code, labels] of Object.entries(alerts?.alerts ?? {})) {
    if (!Array.isArray(labels) || !labels.length) continue;
    add(code, { group: "risk", label: "시장경보 현황", date: alertDay!, observedAt: alerts!.observed_at, href: "/investment-risk",
      detail: labels.join(" · "), points: 0, direction: "neutral" });
  }
  return [
    { name: "DART 실적 일정", href: "/events?country=kr", date: dartDay, observedAt: dartDay ? dartStamp : undefined, state: dartReady ? "used" : "missing",
      detail: dartReady ? "검증된 향후 3일 안의 발표·설명회 일정" : "최근 실적 일정 확인 자료 없음" },
    { name: "지분 공시", href: "/investor-flow/pension", date: pensionDay, observedAt: pensionDay ? pension?.collectedAt : undefined, state: pensionReady ? "used" : "missing",
      detail: pensionReady ? "DART 원본 접수일 기준 · 확인된 지분 변동" : "최근 DART 지분 공시 자료 없음" },
    { name: "시장경보", href: "/investment-risk", date: alertDay, observedAt: alertDay ? alerts?.observed_at : undefined, state: alertsReady ? "context" : "missing",
      detail: alertsReady ? "현재 경보 목록 · 지정·해제 이력이 없어 점수에서 제외" : "당일 기준 경보 목록 없음" },
  ];
}

export async function estimatesSignals({ dates, now, add }: SignalScope): Promise<SourceStatus> {
  const file = await readJson<AnnualHistory>("data/valuation/annual-estimates.json");
  let latest: string | null = null, changes = 0;
  if (file?.schemaVersion === 1 && file.source === "Naver Finance annual consensus" && file.priceBasis === "KRX_REGULAR_CLOSE" && file.records) {
    for (const [code, rows] of Object.entries(file.records)) {
      if (!Array.isArray(rows)) continue;
      const history = rows.filter(row => row.date <= dates[0] && observed(row.observedAt, now)).sort((a, b) => a.date.localeCompare(b.date));
      const current = history.at(-1);
      if (!current) continue;
      if (!latest || current.date > latest) latest = current.date;
      const age = dates.indexOf(current.date), previous = history.at(-2);
      if (age < 0 || age > 2 || !current.fiscalPeriod || current.fiscalPeriod !== previous?.fiscalPeriod ||
          !finite(current.eps) || !finite(previous.eps) || previous.eps === 0) continue;
      const delta = (current.eps - previous.eps) / Math.abs(previous.eps) * 100;
      if (Math.abs(delta) < 5) continue;
      changes++;
      add(code, { group: "company", label: `예상 EPS ${delta > 0 ? "상향" : "하향"}`,
        scoreSource: "estimates",
        detail: `${current.fiscalPeriod} 결산 전망 · ${previous.eps.toLocaleString("ko-KR")}원 → ${current.eps.toLocaleString("ko-KR")}원 (${signed(delta)})`,
        date: localDate(Date.parse(current.observedAt)), observedAt: current.observedAt, href: "/valuation/stocks",
        direction: sign(delta), points: Math.min(18, 9 + Math.abs(delta) / 3) * (1 - age * 0.2) });
    }
  }
  const ready = latest && dates.slice(0, 3).includes(latest);
  return { name: "연간 컨센서스", href: "/valuation/stocks", date: latest, state: ready ? "used" : "missing",
    detail: ready ? `동일 결산연도 EPS 직전 관측과 비교 · 변동 ${changes}건` : "최근 같은 결산연도 컨센서스 자료 없음" };
}

function materialChange(next: number | null, previous: number | null, metric: string) {
  if (!finite(next) || !finite(previous)) return null;
  if (previous < 0 && next > 0) return { label: `${metric} 흑자 전환`, direction: "up" as const, points: 18 };
  if (previous > 0 && next < 0) return { label: `${metric} 적자 전환`, direction: "down" as const, points: 18 };
  if (Math.abs(previous) < 1e9) return null;
  const change = (next - previous) / Math.abs(previous) * 100;
  return Math.abs(change) >= 25 ? { label: `${metric} ${signed(change)}`, direction: sign(change), points: Math.min(17, 9 + Math.abs(change) / 10) } : null;
}

export async function financialSignals({ dates, now, add }: SignalScope): Promise<SourceStatus[]> {
  const [financials, values] = await Promise.all([
    Promise.all((["kospi200", "kosdaq150"] as const).map(i => readFinancialPublication(financialPath(i)).catch(() => null))),
    Promise.all(([undefined, "kospi200", "kosdaq150"] as const).map(i => readValueBoard(i).catch(() => null))),
  ]);
  const today = localDate(now.getTime()), start = dates.at(-1)!;
  const filed = (stamp: string) => /^\d{4}-\d{2}-\d{2}$/.test(stamp) && stamp <= today;
  let latestFinancial: string | null = null, recentFinancial = 0, latestValue: string | null = null, recentValue = 0;
  for (const pub of financials) for (const company of pub?.companies ?? []) {
    const reports = company.reports.filter(r => filed(r.filedAt) && observed(r.fetchedAt, now));
    const current = reports.sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
    if (!current) continue;
    if (!latestFinancial || current.filedAt > latestFinancial) latestFinancial = current.filedAt;
    if (current.filedAt < start) continue;
    recentFinancial++;
    const prior = reports.find(r => r.year === current.year - 1 && r.quarter === current.quarter && r.scope === current.scope);
    const comparison = prior ? materialChange(current.values.operatingProfit, prior.values.operatingProfit, "영업이익") : null;
    add(company.code, { group: "company", scoreSource: "financials", label: comparison?.label ?? "재무 공시 접수", date: current.filedAt, href: dartReportUrl(current.receipt),
      detail: `${current.periodEnd} · ${current.scope === "CFS" ? "연결" : "별도"} 공시${comparison ? " · 전년 같은 기간 대비" : ""}`,
      direction: comparison?.direction ?? "neutral", points: comparison?.points ?? 9 });
  }
  const seen = new Set<string>();
  for (const pub of values) for (const { company, data } of pub?.stocks ?? []) {
    const current = data.reports.filter(r => filed(r.filedAt) && observed(r.fetchedAt, now))
      .sort((a, b) => b.end.localeCompare(a.end) || a.scope.localeCompare(b.scope))[0];
    if (!current) continue;
    if (!latestValue || current.filedAt > latestValue) latestValue = current.filedAt;
    if (current.filedAt < start || !/^\d{14}$/.test(current.receipt) || seen.has(company.code)) continue;
    seen.add(company.code);
    recentValue++;
    const cash = materialChange(current.current.flows.cfo, current.prior?.flows.cfo ?? null, "영업현금흐름");
    if (cash) add(company.code, { group: "company", scoreSource: "cashflow", label: cash.label, date: current.filedAt, href: `/value-investing/${company.code}`,
      detail: `${current.end} · 같은 공시의 전년 동기 대비`, direction: cash.direction, points: cash.points });
  }
  return [
    { name: "재무건전성", href: "/financials", date: latestFinancial, state: recentFinancial ? "used" : latestFinancial ? "context" : "missing",
      detail: latestFinancial ? `최근 공시 ${recentFinancial}건 · 영업이익 전년 동기 비교` : "검증된 재무 공시 없음" },
    { name: "가치투자 분석", href: "/value-investing", date: latestValue, state: recentValue ? "used" : latestValue ? "context" : "missing",
      detail: latestValue ? `최근 공시 ${recentValue}건 · 영업현금흐름 전년 동기 비교` : "검증된 현금흐름 공시 없음" },
  ];
}
