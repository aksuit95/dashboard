import { calendarNote, daySessions, localDate, timeText, zonedTime, type TradingSession } from "./market-hours";

export type SessionKind = "kr" | "after" | "nxt" | "us" | "closed";
type ActiveSessionKind = Exclude<SessionKind, "closed">;

export type SessionSpan = {
  kind: ActiveSessionKind;
  start: number;
  end: number;
};

export const sessionLabels = {
  kr: "KR 정규",
  after: "KR 애프터",
  nxt: "NXT",
  us: "US 정규",
} satisfies Record<ActiveSessionKind, string>;

const DAY = 24 * 60;
const SEOUL = "Asia/Seoul";
const sessionPriority: ActiveSessionKind[] = ["us", "kr", "after", "nxt"];

function stripKind(session: TradingSession, krRegularEnd: number | undefined): ActiveSessionKind | null {
  if (session.market === "us") return session.phase === "regular" ? "us" : null;
  if (session.market === "nxt") return "nxt";
  if (session.phase === "regular" || (session.phase === "auction" && session.start === krRegularEnd)) return "kr";
  return session.phase === "after" ? "after" : null;
}

export function sessionSpans(date: string): SessionSpan[] {
  const start = zonedTime(date, 0, SEOUL);
  const end = start + DAY * 60_000;
  const sessions = daySessions(date)
    .filter(session => session.start < end && start < session.end)
    .sort((a, b) => a.start - b.start);
  const krRegularEnd = sessions.find(session => session.market === "krx" && session.phase === "regular")?.end;
  const groups: Record<ActiveSessionKind, SessionSpan[]> = { kr: [], after: [], nxt: [], us: [] };

  for (const session of sessions) {
    const kind = stripKind(session, krRegularEnd);
    if (!kind) continue;
    const from = (Math.max(start, session.start) - start) / 60_000;
    const to = (Math.min(end, session.end) - start) / 60_000;
    const previous = groups[kind].at(-1);
    if (previous && from <= previous.end) previous.end = Math.max(previous.end, to);
    else groups[kind].push({ kind, start: from, end: to });
  }
  return Object.values(groups).flat();
}

export function seoulMinutes(now: Date): number {
  const time = now.getTime();
  return (time - zonedTime(localDate(time), 0, SEOUL)) / 60_000;
}

export function seoulSession(now: Date, spans = sessionSpans(localDate(now.getTime()))): { kind: SessionKind; label: string } {
  const minute = seoulMinutes(now);
  const kind = sessionPriority.find(kind => spans.some(span => span.kind === kind && span.start <= minute && minute < span.end));
  if (kind) return { kind, label: sessionLabels[kind] };
  const note = calendarNote("krx", localDate(now.getTime()));
  return { kind: "closed", label: note && note !== "주말 휴장" ? note : "휴장" };
}

export function formatClock(now: Date): string {
  return timeText(now.getTime(), SEOUL, true);
}

export function formatHm(minutes: number): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const seconds = Math.round(minutes * 60) % 60;
  const clock = pad(Math.floor(minutes / 60)) + ":" + pad(Math.floor(minutes % 60));
  return seconds ? clock + ":" + pad(seconds) : clock;
}
