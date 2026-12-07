import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { commonChanges } from "@/lib/etf/common";
import { readEtfPublication } from "@/lib/etf/publication";
import { readInvestorPublication } from "@/lib/sources/investor-flow-publication";
import { readMinerviniPublication } from "@/lib/sources/minervini-publication";
import type { TossStockFlow } from "@/lib/sources/toss-investor-flow";
import { finite, median, positive, sign, signed, type MinerviniEvidence, type Signal } from "./rank";
import type { SourceStatus } from "./prices";

export type AddSignal = (code: string, signal: Signal) => void;
export type SignalScope = { date: string; now: Date; dates: string[]; add: AddSignal };
export const readJson = async <T,>(path: string): Promise<T | null> =>
  readFile(path, "utf8").then(value => JSON.parse(value) as T).catch(() => null);
export const observed = (stamp: string | null | undefined, now: Date) =>
  Boolean(stamp && Number.isFinite(Date.parse(stamp)) && Date.parse(stamp) <= now.getTime());

export async function investorSignals({ dates, now, add }: SignalScope): Promise<SourceStatus> {
  const saved = await readInvestorPublication().catch(() => null);
  const href = "/investor-flow/kospi200", name = "투자자별 수급";
  let latest: string | null = null, observedAt: string | undefined, count = 0;
  for (const universe of ["kospi200", "kosdaq150"] as const) {
    const eligible = saved?.snapshots.filter(row => row.universe === universe && row.view === "stocks" &&
      !row.error && row.toss && dates.slice(0, 3).includes(row.as_of)).sort((a, b) => b.as_of.localeCompare(a.as_of)) ?? [];
    for (const row of eligible) {
      let flow: TossStockFlow;
      try { flow = JSON.parse(row.tossEncoding ? gunzipSync(Buffer.from(row.toss!, "base64")).toString("utf8") : row.toss!); }
      catch { continue; }
      if (flow.membershipBasis !== "INDEX_CONSTITUENTS_AS_OF" || flow.asOf !== row.as_of || !observed(flow.collectedAt, now) || !Array.isArray(flow.rows)) continue;
      const age = dates.indexOf(flow.asOf);
      if (!latest || flow.asOf > latest) { latest = flow.asOf; observedAt = flow.collectedAt; }
      count += flow.rows.length;
      for (const stock of flow.rows) {
        if (stock.error || stock.points.at(-1)?.date !== flow.asOf) continue;
        const point = stock.points.at(-1)!;
        for (const [investor, label] of [["foreign", "외국인"], ["institution", "기관"]] as const) {
          const current = point[investor];
          const previous = stock.points.slice(-21, -1);
          const values = previous.map(p => p[investor]).filter(finite);
          if (!finite(current) || values.length < 10) continue;
          const typical = median(values.map(Math.abs));
          const multiple = Math.abs(current) / typical;
          const lastFive = previous.slice(-5).map(p => p[investor]);
          const total = lastFive.every(finite) ? lastFive.reduce((sum, value) => sum! + value!, 0) : null;
          const changeSide = total != null && total * current < 0 && Math.abs(current) >= Math.abs(total) / 5;
          if (typical < 1000 || multiple < (changeSide ? 1.8 : 2.5)) continue;
          add(stock.code, { group: "flow", date: point.date, observedAt: flow.collectedAt, href: `/investor-flow/${universe}/stocks`,
            label: `${label} ${current > 0 ? "순매수" : "순매도"} ${changeSide ? "전환" : "확대"}`,
            detail: `${Math.abs(current).toLocaleString("ko-KR")}주 · 직전 수급 절댓값 중앙값의 ${multiple.toFixed(1)}배`,
            direction: sign(current), points: Math.min(16, 6 + multiple * 2) * (1 - age * 0.2) });
        }
      }
      break;
    }
  }
  return { name, href, date: latest ?? saved?.runs.filter(run => run.as_of <= dates[0] && observed(run.finished_at, now)).map(run => run.as_of).sort().at(-1) ?? null,
    state: latest ? "used" : "missing", observedAt, detail: latest ? `기준일 포함 최근 3거래일 자료 · 최대 ${count}종목` : "최근 3거래일의 검증된 종목별 수급 없음" };
}

type ShortRow = {
  code: string; date: string; session_status?: string;
  short_value_ratio_pct: number | null; short_value_ratio_pct_mean_20: number | null;
  short_value_ratio_pct_change_1d: number | null; short_value: number | null;
  latest_lending?: { as_of: string; change_shares_pct: number | null; updated_at: string | null; collected_at: string | null };
};
type ShortFile = {
  schema_version: string; is_sample: boolean; universe: string; as_of: string; collected_at: string; stocks: ShortRow[];
  price_basis: { exchange: string; session: string; price_time: string; timezone: string; adjusted: boolean };
};

export async function shortSignals({ dates, now, add }: SignalScope): Promise<SourceStatus> {
  const files = await Promise.all([readJson<ShortFile>("data/stocks.json"), readJson<ShortFile>("data/short-selling-kosdaq150/stocks.json")]);
  let latest: string | null = null, saved: string | null = null, observedAt: string | undefined;
  for (const [i, file] of files.entries()) {
    const p = file?.price_basis;
    if (!file || file.schema_version !== "short-selling.krx-close.v1" || file.is_sample !== false ||
        file.universe !== (i === 0 ? "kospi200" : "kosdaq150") || p?.exchange !== "KRX" || p.session !== "regular" ||
        p.price_time !== "15:30:00" || p.timezone !== "Asia/Seoul" || p.adjusted !== false || !observed(file.collected_at, now) ||
        !Array.isArray(file.stocks) || file.as_of > dates[0]) continue;
    if (!saved || file.as_of > saved) saved = file.as_of;
    const age = dates.indexOf(file.as_of);
    if (age < 0 || age >= 3) continue;
    if (!latest || file.as_of > latest) { latest = file.as_of; observedAt = file.collected_at; }
    for (const row of file.stocks) {
      if (row.date !== file.as_of || row.session_status !== "trading") continue;
      const mean = row.short_value_ratio_pct_mean_20, ratio = row.short_value_ratio_pct, change = row.short_value_ratio_pct_change_1d;
      if (finite(mean) && finite(ratio) && finite(change) && positive(row.short_value) && row.short_value >= 100e6) {
        const gap = ratio - mean;
        if (Math.abs(gap) >= 3 && gap * change > 0 && Math.abs(change) >= 1.5) add(row.code, {
          group: "short", date: row.date, observedAt: file.collected_at, href: "/short-selling", direction: sign(gap),
          label: `공매도 거래 비중 ${gap > 0 ? "확대" : "축소"}`, detail: `${ratio.toFixed(2)}% · 20일 평균 대비 ${signed(gap, "%p")} · 전일 대비 ${signed(change, "%p")}`,
          points: Math.min(15, 6 + Math.abs(gap)) * (1 - age * 0.2),
        });
      }
      const loan = row.latest_lending;
      const loanAge = loan ? dates.slice(0, 3).indexOf(loan.as_of) : -1;
      if (loan && loanAge >= 0 && loan.as_of <= file.as_of && finite(loan.change_shares_pct) && Math.abs(loan.change_shares_pct) >= 0.15 &&
          observed(loan.collected_at, now) && (!loan.updated_at || observed(loan.updated_at, now))) {
        add(row.code, { group: "short", date: loan.as_of, observedAt: loan.updated_at ?? loan.collected_at ?? undefined,
          href: "/short-selling", label: `대차잔고 ${loan.change_shares_pct > 0 ? "증가" : "감소"}`,
          detail: `상장주식수 대비 잔고 ${signed(loan.change_shares_pct, "%p")} 변화 · 토스증권`,
          points: Math.min(13, 7 + 5 * Math.abs(loan.change_shares_pct)) * (1 - loanAge * 0.2), direction: sign(loan.change_shares_pct) });
      }
    }
  }
  return { name: "공매도·대차", href: "/short-selling", date: latest ?? saved, observedAt, state: latest ? "used" : "missing",
    detail: latest ? "원본의 비중·대차 기준일을 개별 표시 · 공매도 집계의 거래소 범위는 미검증" : "최근 3거래일 자료 없음" };
}

export async function etfSignals({ date, dates, now, add }: SignalScope): Promise<SourceStatus> {
  const pub = await readEtfPublication().catch(() => null);
  const snapshots = pub?.snapshots.filter(snapshot => snapshot.source === "KRX_PDF" && snapshot.asOf <= date &&
    observed(snapshot.collectedAt, now) && Array.isArray(snapshot.holdings)) ?? [];
  const after = snapshots.filter(snapshot => snapshot.asOf === date);
  const pairs = after.flatMap(item => {
    const etfCode = item.etfCode ?? "396500";
    const before = snapshots.find(s => (s.etfCode ?? "396500") === etfCode && s.asOf === dates[1]);
    return before ? [{ etfCode, before, after: item }] : [];
  });
  const common = commonChanges(pairs);
  for (const [side, rows] of Object.entries(common)) for (const row of rows) {
    const meaningful = row.entries.filter(item => item.before === 0 || Math.abs(item.delta / item.before) >= 0.05);
    if (meaningful.length < 2) continue;
    const label = side === "increase" ? "증가" : "감소";
    add(row.code, { group: "flow", label: `ETF 편입 수량 동반 ${label}`, date, href: "/etf-holdings",
      detail: `${meaningful.length}개 반도체 ETF의 설정단위당 보유 수량 ${label}`, direction: "neutral", points: Math.min(15, 7 + meaningful.length * 2) });
  }
  return { name: "ETF 보유 종목", href: "/etf-holdings", date: snapshots.map(s => s.asOf).sort().at(-1) ?? null,
    state: pairs.length >= 2 ? "used" : "missing", detail: pairs.length >= 2 ? `${pairs.length}개 ETF의 연속 거래일 구성 비교` : "비교 가능한 당일·직전 거래일 ETF 자료 부족" };
}

export async function technicalSignals({ date, now, add }: SignalScope) {
  const publication = await readMinerviniPublication().catch(() => null);
  const snapshots = Object.values(publication?.snapshots ?? {}).filter(snapshot => snapshot.asOf <= date && observed(snapshot.fetchedAt, now));
  const current = snapshots.filter(snapshot => snapshot.asOf === date);
  const rows = new Map<string, { close: number; evidence: MinerviniEvidence }>();
  for (const snapshot of current) for (const row of snapshot.rows) {
    if (row.date !== date || row.tradable === false) continue;
    if (positive(row.price) && finite(row.score) && finite(row.rs) && row.rs >= 0 && row.rs <= 100 && typeof row.vcp === "boolean") {
      rows.set(row.code, { close: row.price, evidence: { date, observedAt: snapshot.fetchedAt, score: row.score, rs: row.rs, vcp: row.vcp } });
    }
    if (!finite(row.volumeRatio) || row.volumeRatio < 2 || !finite(row.turnover) || row.turnover < 1e9) continue;
    add(row.code, { group: "activity", label: "거래량 확대", date, observedAt: snapshot.fetchedAt, href: "/minervini",
      detail: `직전 50거래일 평균 거래량 대비 ${row.volumeRatio.toFixed(1)}배`, direction: "neutral", points: Math.min(15, 5 + row.volumeRatio * 3) });
  }
  const source: SourceStatus = { name: "미너비니 기술적 분석", href: "/minervini", date: snapshots.map(s => s.asOf).sort().at(-1) ?? null,
    observedAt: current.map(snapshot => snapshot.fetchedAt).sort().at(-1), state: current.length ? "used" : "missing",
    detail: current.length ? "당일 KRX 거래량 비교 · 종가가 일치하는 종목의 종합점수·RS·VCP" : "당일 기술적 분석 저장본 없음" };
  return { source, minerviniRows: rows };
}
