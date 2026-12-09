import { readFile } from "node:fs/promises";
import { krxCloseTime } from "@/config/market-calendar";
import { krxCloseVerification } from "@/lib/market/market-live";
import { readMarketLivePublication } from "@/lib/sources/market-live-publication";
import { readSectorPublication, type SectorPublication } from "@/lib/sources/sector-publication";
import type { ChangeBoard } from "./board";
import { applyBuyStretch, rankPublishedScoreChanges } from "./buy-stretch";
import { closingActivity, closingTurnovers } from "./closing-activity";
import { backfilledClosingActivity } from "./closing-activity-backfill";
import { recentSessions } from "./prices";
import { codePattern, finite, positive, turnoverSignal, type ScoreSource } from "./rank";
import {
  comparisonCoverage, rankFiveSessionChanges, rankScoreChanges, withFiveSessionChanges, withRecommendationStreaks,
  type RecommendationPeriod, type ScoreDay,
} from "./recommendations";
import { calculateSectorLeadership } from "./sector-leadership-data";

export const scorePath = "data/stock-changes/scores.json";
const fiveSessionBackfillPath = "data/stock-changes/five-session-backfill.json";
export type ScorePublication = { version: 1; exchange: "KRX"; priceTime: "15:30 KST"; sessions: ScoreDay[] };

const sourceLabels = [
  ["지분 공시", "ownership"], ["연간 컨센서스", "estimates"], ["재무건전성", "financials"],
  ["가치투자 분석", "cashflow"], ["ADR·환율 프록시", "overseas"],
] as const;

export function captureScoreDay(board: ChangeBoard): ScoreDay | null {
  if (!board.date || !board.previous || board.error || krxCloseTime(board.date) !== "15:30" || krxCloseTime(board.previous) !== "15:30") return null;
  const prices: ScoreDay["prices"] = {};
  for (const [code, quote] of board.closes) {
    if (finite(quote.change) && positive(quote.close) && positive(quote.previous)) prices[code] = [quote.previous, quote.close];
  }
  if (!Object.keys(prices).length) return null;
  const available: ScoreSource[] = ["price"];
  for (const [label, source] of sourceLabels) {
    if (board.sources.some(status => status.name === label && status.state !== "missing")) available.push(source);
  }
  const rows = board.rows.filter(row => prices[row.code] && row.signals.some(signal => signal.scoreSource))
    .map(row => ({ ...row, signals: row.signals.filter(signal => signal.scoreSource) }));
  return { date: board.date, previous: board.previous, capturedAt: board.generatedAt, rows, prices, coverage: board.coverage,
    activityVerification: krxCloseVerification, available, trends: board.trends };
}

export async function readScorePublication(file = scorePath): Promise<ScorePublication> {
  const empty = { version: 1, exchange: "KRX", priceTime: "15:30 KST", sessions: [] } satisfies ScorePublication;
  try {
    const data = JSON.parse(await readFile(file, "utf8")) as ScorePublication;
    if (data.version !== 1 || data.exchange !== "KRX" || data.priceTime !== "15:30 KST" || !Array.isArray(data.sessions)) throw new Error("점수 저장본 형식 오류");
    for (const session of data.sessions) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(session.date) || !session.previous || !/^\d{4}-\d{2}-\d{2}$/.test(session.previous) ||
          session.previous >= session.date || krxCloseTime(session.date) !== "15:30" || krxCloseTime(session.previous) !== "15:30" ||
          !Number.isFinite(Date.parse(session.capturedAt)) || Date.parse(session.capturedAt) < Date.parse(`${session.date}T15:30:00+09:00`) ||
          !Array.isArray(session.rows) || !session.prices || !Array.isArray(session.coverage?.flow) || !Array.isArray(session.coverage?.short) ||
          !Array.isArray(session.available) || Object.entries(session.prices).some(([code, pair]) =>
            !codePattern.test(code) || !Array.isArray(pair) || pair.length !== 2 || !positive(pair[0]) || !positive(pair[1]))) {
        throw new Error("KRX 점수 저장 기준 검증 실패");
      }
      if ([session.coverage.activity, session.coverage.lending].some(codes =>
        codes !== undefined && (!Array.isArray(codes) || codes.some(code => !codePattern.test(code))))) {
        throw new Error("KRX 점수 자료 범위 형식 오류");
      }
      // Historical files used one source label for shorting and lending.
      for (const row of session.rows) row.signals = row.signals.map(signal =>
        signal.group === "short" && signal.scoreSource === "short" && signal.label.startsWith("대차잔고")
          ? { ...signal, scoreSource: "lending" } : signal);
      session.coverage.lending ??= session.rows.filter(row => row.signals.some(signal =>
        signal.scoreSource === "lending" && signal.date === session.date)).map(row => row.code);
      if (session.trends && Object.entries(session.trends).some(([code, trend]) =>
        !Object.hasOwn(session.prices, code) || !trend || (trend.market !== "KOSPI" && trend.market !== "KOSDAQ") ||
        !finite(trend.momentum) || typeof trend.above50 !== "boolean" || typeof trend.below50 !== "boolean" || typeof trend.trendTemplate !== "boolean")) {
        throw new Error("KRX 추세 저장 기준 검증 실패");
      }
      if (session.activityVerification !== krxCloseVerification && session.coverage.activity) {
        delete session.coverage.activity;
        // The old score capture could also use the unchecked archive quote as its close.
        let legacy;
        try { legacy = readMarketLivePublication(session.date)?.closingSnapshot; } catch { /* No archive to compare. */ }
        const excluded = new Set<string>();
        if (legacy && legacy.verification !== krxCloseVerification && Array.isArray(legacy.stocks)) {
          for (const stock of legacy.stocks) if (stock && session.prices[stock.code]?.[1] === stock.price) {
            delete session.prices[stock.code];
            if (session.trends) delete session.trends[stock.code];
            excluded.add(stock.code);
          }
        }
        session.rows = session.rows.filter(row => !excluded.has(row.code)).map(row =>
          ({ ...row, turnover: undefined, signals: row.signals.filter(signal => signal.group !== "activity") }));
      }
    }
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
    throw error;
  }
}

const scoreCoverage = (day: ScoreDay) =>
  day.coverage.flow.length + day.coverage.short.length + (day.coverage.lending?.length ?? 0) +
  (day.coverage.activity?.length ?? 0) + day.available.length;

export function preferScoreDay(candidate: ScoreDay, current: ScoreDay | undefined) {
  if (!current) return true;
  const priceCount = Object.keys(candidate.prices).length - Object.keys(current.prices).length;
  if (priceCount !== 0) return priceCount > 0;
  if (scoreCoverage(candidate) !== scoreCoverage(current)) return scoreCoverage(candidate) > scoreCoverage(current);
  return Object.keys(candidate.trends ?? {}).length > Object.keys(current.trends ?? {}).length;
}

export function retainTrendCoverage(day: ScoreDay, saved: ScoreDay | undefined): ScoreDay {
  if (day.date !== saved?.date || !saved.trends) return day;
  const trends = { ...day.trends };
  for (const [code, trend] of Object.entries(saved.trends)) {
    const prices = day.prices[code], prior = saved.prices[code];
    if (!trends[code] && prices && prior && prices[0] === prior[0] && prices[1] === prior[1]) trends[code] = trend;
  }
  return { ...day, trends };
}

function restoreClosingActivity(day: ScoreDay, observedAt: Date): ScoreDay {
  const dates = recentSessions(day.date, 5);
  const recovered = dates.slice(0, 4).map(date => backfilledClosingActivity(date, observedAt));
  if (day.coverage.activity && !recovered.some(Boolean)) return day;
  const now = new Date(day.capturedAt);
  const trades = dates.slice(0, 4).map((date, i) => {
    const snapshot = closingActivity(date, dates[i + 1], now) ?? recovered[i];
    return new Map(snapshot?.stocks.map(stock => [stock.code, stock]));
  });
  const activity: string[] = [];
  const rows = day.rows.map(row => {
    const { turnover, priorTurnovers } = closingTurnovers(row.code, row.close, trades);
    const signals = row.signals.filter(signal => signal.group !== "activity");
    const signal = turnoverSignal({ turnover, priorTurnovers }, day.date, row.change);
    if (signal) signals.push(signal);
    return { ...row, turnover, signals };
  });
  for (const [code, [, close]] of Object.entries(day.prices)) {
    const { turnover, priorTurnovers } = closingTurnovers(code, close, trades);
    if (positive(turnover) && priorTurnovers && priorTurnovers.length >= 2) activity.push(code);
  }
  return { ...day, rows, activityVerification: krxCloseVerification, coverage: { ...day.coverage, activity } };
}

export function scoreDaysAsOf(sessions: ScoreDay[], observedAt: Date) {
  return new Map(sessions.filter(day => Date.parse(day.capturedAt) <= observedAt.getTime())
    .map(day => [day.date, restoreClosingActivity(day, observedAt)]));
}

export async function readFiveSessionBackfill(now: Date) {
  const publication = await readScorePublication(fiveSessionBackfillPath).catch(() => null);
  return scoreDaysAsOf(publication?.sessions ?? [], now);
}

export function fiveSessionSnapshots(date: string, days: ReadonlyMap<string, ScoreDay>, backfilled: ReadonlyMap<string, ScoreDay>) {
  const dates = recentSessions(date, 6);
  const sessions = dates.flatMap(day => {
    const snapshot = days.get(day) ?? backfilled.get(day);
    return snapshot ? [snapshot] : [];
  });
  return { date: dates[5] ?? null, sessions };
}

export function publishedFiveSessionView(sessions: readonly ScoreDay[], sectors: SectorPublication | null, now: Date) {
  const weekly = rankFiveSessionChanges(sessions);
  if (!weekly) return null;
  const current = sessions[0];
  return {
    coverage: weekly.coverage,
    comparedDate: weekly.older.date,
    ranked: applyBuyStretch(weekly.ranked, current, sectors),
    sectorLeadership: calculateSectorLeadership(sectors, current, weekly.older, weekly.ranked, now, weekly.hasContinuousCloses),
  };
}

export async function loadScoreChanges(board: ChangeBoard, period: RecommendationPeriod = "1") {
  const now = new Date(board.generatedAt);
  const [publication, sectorPublication, backfilled] = await Promise.all([
    readScorePublication().catch(() => null), readSectorPublication().catch(() => null),
    readFiveSessionBackfill(now),
  ]);
  const days = scoreDaysAsOf(publication?.sessions ?? [], now);
  const live = captureScoreDay(board);
  if (live && preferScoreDay(live, days.get(live.date))) days.set(live.date, retainTrendCoverage(live, days.get(live.date)));
  const dates = [...days.keys()].filter(date => board.date !== null && date <= board.date).sort().reverse();
  for (const date of dates) {
    const current = days.get(date)!;
    const previous = current.previous ? days.get(current.previous) : null;
    if (!previous) continue;
    const rank = (day: ScoreDay, prior: ScoreDay) => rankPublishedScoreChanges(day, prior, sectorPublication);
    const recommendations = rank(current, previous);
    if (date === board.date && !recommendations.buy.length && !recommendations.sell.length &&
        !current.coverage.flow.length && !current.coverage.short.length && !current.coverage.lending?.length && dates.length > 1) continue;
    const { date: fiveSessionDate, sessions: fiveSessionDays } = fiveSessionSnapshots(date, days, backfilled);
    const weekly = period === "5" ? publishedFiveSessionView(fiveSessionDays, sectorPublication, now) : null;
    const ranked = period === "5"
      ? weekly && weekly.coverage.prices ? weekly.ranked : rankScoreChanges(null, null)
      : withFiveSessionChanges(withRecommendationStreaks(recommendations, current, days, rank), fiveSessionDays);
    return { date, previous: previous.date, capturedAt: current.capturedAt, reconstructed: Boolean(current.reconstructedAt),
      fiveSessionDate,
      fiveSessionReconstructed: fiveSessionDays.length === 6 && fiveSessionDays.slice(1).some(day => Boolean(day.reconstructedAt)),
      coverage: period === "5" ? weekly?.coverage ?? null : comparisonCoverage(current, previous),
      streakAvailable: previous.previous !== null && days.has(previous.previous),
      sectorLeadership: period === "5"
        ? weekly?.sectorLeadership ?? null
        : calculateSectorLeadership(sectorPublication, current, previous, recommendations, now),
      recommendations: ranked };
  }
  return { date: null, previous: null, capturedAt: null, reconstructed: false, streakAvailable: false, coverage: null,
    fiveSessionDate: null, fiveSessionReconstructed: false,
    sectorLeadership: null, recommendations: rankScoreChanges(null, null) };
}
