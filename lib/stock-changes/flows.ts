import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { commonChanges } from "@/lib/etf/common";
import { readEtfPublication } from "@/lib/etf/publication";
import { readInvestorPublication } from "@/lib/sources/investor-flow-publication";
import { readMinerviniPublication } from "@/lib/sources/minervini-publication";
import type { TossStockFlow } from "@/lib/sources/toss-investor-flow";
import { codePattern, finite, median, positive, sign, signed, type MinerviniEvidence, type Signal } from "./rank";
import type { SourceStatus } from "./prices";

export type AddSignal = (code: string, signal: Signal) => void;
export type SignalScope = { date: string; now: Date; dates: string[]; add: AddSignal; covered?: (code: string) => void };
export const readJson = async <T,>(path: string): Promise<T | null> =>
  readFile(path, "utf8").then(value => JSON.parse(value) as T).catch(() => null);
export const observed = (stamp: string | null | undefined, now: Date) =>
  Boolean(stamp && Number.isFinite(Date.parse(stamp)) && Date.parse(stamp) <= now.getTime());

export async function investorSignals({ dates, now, add, covered }: SignalScope): Promise<SourceStatus> {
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
          if (age === 0) covered?.(stock.code);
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

const shortDirectories = ["data", "data/short-selling-kosdaq150"];

async function shortFiles(now: Date, date: string) {
  const files = await Promise.all(shortDirectories.map(path => readJson<ShortFile>(`${path}/stocks.json`)));
  return files.filter((file, i): file is ShortFile => {
    const p = file?.price_basis;
    return Boolean(file && file.schema_version === "short-selling.krx-close.v1" && file.is_sample === false &&
      file.universe === (i === 0 ? "kospi200" : "kosdaq150") && p?.exchange === "KRX" && p.session === "regular" &&
      p.price_time === "15:30:00" && p.timezone === "Asia/Seoul" && p.adjusted === false && observed(file.collected_at, now) &&
      Array.isArray(file.stocks) && file.as_of <= date);
  });
}

export async function shortSignals({ dates, now, add, covered }: SignalScope): Promise<SourceStatus> {
  const files = await shortFiles(now, dates[0]);
  let latest: string | null = null, saved: string | null = null, observedAt: string | undefined, count = 0;
  for (const file of files) {
    if (!saved || file.as_of > saved) saved = file.as_of;
    const age = dates.indexOf(file.as_of);
    if (age < 0 || age >= 3) continue;
    if (!latest || file.as_of > latest) { latest = file.as_of; observedAt = file.collected_at; }
    for (const row of file.stocks) {
      if (row.date !== file.as_of || row.session_status !== "trading") continue;
      const mean = row.short_value_ratio_pct_mean_20, ratio = row.short_value_ratio_pct, change = row.short_value_ratio_pct_change_1d;
      if (age === 0 && finite(mean) && finite(ratio) && finite(change) && finite(row.short_value)) {
        covered?.(row.code);
        count++;
      }
      if (finite(mean) && finite(ratio) && finite(change) && positive(row.short_value) && row.short_value >= 100e6) {
        const gap = ratio - mean;
        if (Math.abs(gap) >= 3 && gap * change > 0 && Math.abs(change) >= 1.5) add(row.code, {
          group: "short", scoreSource: "short", date: row.date, observedAt: file.collected_at, href: "/short-selling", direction: sign(gap),
          label: `공매도 거래 비중 ${gap > 0 ? "확대" : "축소"}`, detail: `${ratio.toFixed(2)}% · 20일 평균 대비 ${signed(gap, "%p")} · 전일 대비 ${signed(change, "%p")}`,
          points: Math.min(15, 6 + Math.abs(gap)) * (1 - age * 0.2),
        });
      }
    }
  }
  return { name: "공매도", href: "/short-selling", date: latest ?? saved, observedAt, state: count ? "used" : latest ? "context" : "missing",
    detail: count ? `당일 비교 자료 ${count}종목 · 공매도 집계의 거래소 범위는 미검증` : "기준일의 점수 비교 자료 대기" };
}

type LendingFile = {
  version: 1; source: "TOSS_SECURITIES"; universe: string;
  rows: { code: string; date: string; previous: string; quantity: number; previousQuantity: number; listedShares: number;
    updatedAt: string; previousUpdatedAt: string; collectedAt: string }[];
};

export async function lendingSignals({ dates, now, add, covered }: SignalScope): Promise<SourceStatus> {
  const [files, legacy] = await Promise.all([
    Promise.all(shortDirectories.map(path => readJson<LendingFile>(`${path}/lending.json`))),
    shortFiles(now, dates[0]),
  ]);
  const href = "/short-selling", loans = new Map<string, NonNullable<ShortRow["latest_lending"]>>();
  function remember(code: string, item: NonNullable<ShortRow["latest_lending"]>) {
    const age = dates.indexOf(item.as_of);
    if (!codePattern.test(code) || age < 0 || age >= 3 || !finite(item.change_shares_pct) ||
        !observed(item.collected_at, now) || (item.updated_at && !observed(item.updated_at, now))) return;
    const saved = loans.get(code);
    if (!saved || saved.as_of < item.as_of || (saved.as_of === item.as_of && saved.collected_at! <= item.collected_at!)) loans.set(code, item);
  }
  for (const file of legacy) for (const row of file.stocks) {
    const loan = row.latest_lending;
    if (row.session_status === "trading" && loan && loan.as_of <= file.as_of) remember(row.code, loan);
  }
  for (const [i, file] of files.entries()) {
    if (file?.version !== 1 || file.source !== "TOSS_SECURITIES" ||
        file.universe !== (i === 0 ? "kospi200" : "kosdaq150") || !Array.isArray(file.rows)) continue;
    for (const row of file.rows) {
      if (!row || dates[dates.indexOf(row.date) + 1] !== row.previous ||
          ![row.quantity, row.previousQuantity, row.listedShares].every(Number.isSafeInteger) ||
          row.quantity < 0 || row.previousQuantity < 0 || row.listedShares <= 0 ||
          !observed(row.previousUpdatedAt, now) || !observed(row.updatedAt, now) ||
          Date.parse(row.collectedAt) < Math.max(Date.parse(row.updatedAt), Date.parse(row.previousUpdatedAt))) continue;
      remember(row.code, { as_of: row.date, change_shares_pct: (row.quantity - row.previousQuantity) / row.listedShares * 100,
        updated_at: row.updatedAt, collected_at: row.collectedAt });
    }
  }
  let count = 0, latest: string | null = null, observedAt: string | undefined;
  for (const [code, loan] of loans) {
    const age = dates.indexOf(loan.as_of), change = loan.change_shares_pct!;
    if (age === 0) { covered?.(code); count++; }
    if (!latest || latest < loan.as_of) { latest = loan.as_of; observedAt = loan.updated_at ?? loan.collected_at ?? undefined; }
    if (Math.abs(change) < 0.15) continue;
    add(code, { group: "short", scoreSource: "lending", date: loan.as_of, observedAt: loan.updated_at ?? loan.collected_at ?? undefined,
      href, label: `대차잔고 ${change > 0 ? "증가" : "감소"}`,
      detail: `상장주식수 대비 잔고 ${signed(change, "%p")} 변화 · 토스증권`,
      points: Math.min(13, 7 + 5 * Math.abs(change)) * (1 - age * 0.2), direction: sign(change) });
  }
  return { name: "대차잔고", href, date: latest, observedAt, state: count ? "used" : latest ? "context" : "missing",
    detail: count ? `당일·직전 거래일 잔고 확인 · ${count}종목` : "기준일의 점수 비교 자료 대기" };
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

export async function technicalSignals({ date, now }: SignalScope) {
  const publication = await readMinerviniPublication().catch(() => null);
  const snapshots = Object.values(publication?.snapshots ?? {}).filter(snapshot => snapshot.asOf <= date && observed(snapshot.fetchedAt, now));
  const current = snapshots.filter(snapshot => snapshot.asOf === date);
  const rows = new Map<string, { close: number; evidence: MinerviniEvidence }>();
  for (const snapshot of current) for (const row of snapshot.rows) {
    if (row.date !== date || row.tradable === false) continue;
    if (positive(row.price) && finite(row.score) && finite(row.rs) && row.rs >= 0 && row.rs <= 100 && typeof row.vcp === "boolean") {
      rows.set(row.code, { close: row.price, evidence: { date, observedAt: snapshot.fetchedAt, score: row.score, rs: row.rs, vcp: row.vcp } });
    }
  }
  const source: SourceStatus = { name: "미너비니 기술적 분석", href: "/minervini", date: snapshots.map(s => s.asOf).sort().at(-1) ?? null,
    observedAt: current.map(snapshot => snapshot.fetchedAt).sort().at(-1), state: current.length ? "context" : "missing",
    detail: current.length ? "같은 날 종가가 일치하는 종목의 종합점수·RS·VCP 참고" : "당일 기술적 분석 저장본 없음" };
  return { source, minerviniRows: rows };
}
