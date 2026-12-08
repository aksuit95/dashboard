import { KR_HOLIDAYS, krxCloseReadyAt, US_HOLIDAYS, US_TREASURY_HOLIDAYS } from "@/config/market-calendar";
import { localDate, shiftDate, usRegularCloseAt, zonedTime } from "@/lib/market/market-hours";

export { usRegularCloseAt } from "@/lib/market/market-hours";

function isKrxWeekday(date: string): boolean {
  const weekday = new Date(date + "T12:00:00Z").getUTCDay();
  return weekday !== 0 && weekday !== 6 && !KR_HOLIDAYS[date];
}

/** Latest KRX close eligible for the normal afternoon refresh. */
export function closeDate(now = new Date()): string {
  let date = localDate(now.getTime());
  while (!isKrxWeekday(date) || now.getTime() < krxCloseReadyAt(date)) date = shiftDate(date, -1);
  return date;
}

export function nextCloseDelay(now = new Date()): number {
  let date = localDate(now.getTime());
  while (!isKrxWeekday(date) || now.getTime() >= krxCloseReadyAt(date)) date = shiftDate(date, 1);
  return krxCloseReadyAt(date) - now.getTime();
}
function isUsSession(date: string): boolean {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !US_HOLIDAYS[date];
}

/** Latest completed US cash session, in New York trading dates. */
export function usCloseDate(now = new Date()): string {
  let date = localDate(now.getTime(), "America/New_York");
  while (!isUsSession(date) || usRegularCloseAt(date) > now.getTime()) {
    date = shiftDate(date, -1);
  }
  return date;
}

export function nextUsCloseDelay(now = new Date()): number {
  let date = localDate(now.getTime(), "America/New_York");
  while (!isUsSession(date) || usRegularCloseAt(date) <= now.getTime()) {
    date = shiftDate(date, 1);
  }
  return usRegularCloseAt(date) - now.getTime();
}

function lastSeoulMorningRefresh(now: Date, hour = 9): number {
  const date = localDate(now.getTime());
  const refresh = zonedTime(date, hour * 60, "Asia/Seoul");
  return refresh <= now.getTime() ? refresh : zonedTime(shiftDate(date, -1), hour * 60, "Asia/Seoul");
}

/** Publish completed US closes with the daily 09:00 Seoul US indicators refresh. */
export function usRefreshDate(now = new Date(), hour = 9): string {
  return usCloseDate(new Date(lastSeoulMorningRefresh(now, hour)));
}

export function usTreasuryRefreshDate(now = new Date()): string {
  let date = localDate(lastSeoulMorningRefresh(now, 8), "America/New_York");
  for (;;) {
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !US_TREASURY_HOLIDAYS.has(date)) return date;
    date = shiftDate(date, -1);
  }
}

export function nextUsRefreshDelay(now = new Date()): number {
  const date = localDate(now.getTime());
  let next = zonedTime(date, 540, "Asia/Seoul");
  if (next <= now.getTime()) next = zonedTime(shiftDate(date, 1), 540, "Asia/Seoul");
  return next - now.getTime();
}
