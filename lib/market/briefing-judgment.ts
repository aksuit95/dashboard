import { hasKrxCalendar, krxCloseAt } from "@/config/market-calendar";
import { addDays, tradingDay } from "./briefing";

export type JudgmentFields = { fact: string; interpretation: string; nextCheck: string };
export type BriefingJudgment = JudgmentFields & { checked: boolean };
export type BriefingJudgments = Record<string, BriefingJudgment>;

export const JUDGMENT_STORAGE_KEY = "market-briefing-judgments-v1";

type JudgmentStorage = Pick<Storage, "getItem" | "setItem">;

function isCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function isJudgment(value: unknown): value is BriefingJudgment {
  return typeof value === "object" && value !== null &&
    "fact" in value && typeof value.fact === "string" &&
    "interpretation" in value && typeof value.interpretation === "string" &&
    "nextCheck" in value && typeof value.nextCheck === "string" &&
    "checked" in value && typeof value.checked === "boolean";
}

export function readBriefingJudgments(storage: Pick<Storage, "getItem">): BriefingJudgments {
  const raw = storage.getItem(JUDGMENT_STORAGE_KEY);
  if (raw === null) return {};

  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("저장된 내 판단의 형식이 올바르지 않습니다.");
  }

  const judgments: BriefingJudgments = {};
  for (const [date, judgment] of Object.entries(parsed)) {
    if (!isCalendarDate(date) || !isJudgment(judgment)) {
      throw new Error("저장된 내 판단의 형식이 올바르지 않습니다.");
    }
    judgments[date] = judgment;
  }
  return judgments;
}

export function saveBriefingJudgment(storage: JudgmentStorage, date: string, fields: JudgmentFields): BriefingJudgments {
  if (!isCalendarDate(date)) throw new Error("올바른 브리핑 날짜를 선택해 주세요.");
  const judgments = readBriefingJudgments(storage);
  const fact = fields.fact.trim();
  const interpretation = fields.interpretation.trim();
  const nextCheck = fields.nextCheck.trim();

  if (fact || interpretation || nextCheck) {
    const previous = judgments[date];
    const checked = !!nextCheck && previous?.nextCheck === nextCheck && previous.checked;
    judgments[date] = { fact, interpretation, nextCheck, checked };
  } else {
    delete judgments[date];
  }
  storage.setItem(JUDGMENT_STORAGE_KEY, JSON.stringify(judgments));
  return judgments;
}

export function markBriefingJudgmentChecked(storage: JudgmentStorage, date: string): BriefingJudgments {
  const judgments = readBriefingJudgments(storage);
  const judgment = judgments[date];
  if (!judgment?.nextCheck || judgment.checked) return judgments;

  judgments[date] = { ...judgment, checked: true };
  storage.setItem(JUDGMENT_STORAGE_KEY, JSON.stringify(judgments));
  return judgments;
}

export function nextBriefingTradingDay(date: string): string | null {
  if (!isCalendarDate(date) || !hasKrxCalendar(date)) return null;

  try {
    let next = addDays(date, 1);
    while (!tradingDay(next)) next = addDays(next, 1);
    return next;
  } catch {
    return null;
  }
}

export function dueBriefingJudgments(notes: BriefingJudgments, today: string) {
  return Object.entries(notes).flatMap(([date, { nextCheck, checked }]) => {
    if (!nextCheck || checked || date >= today) return [];

    const due = nextBriefingTradingDay(date);
    return due && due <= today ? [{ date, due, nextCheck }] : [];
  }).sort((a, b) => b.due.localeCompare(a.due));
}

export function canWriteBriefingJudgment(date: string, now: Date): boolean {
  if (!isCalendarDate(date)) return false;

  try {
    return tradingDay(date) && now.getTime() >= krxCloseAt(date);
  } catch {
    return false;
  }
}
