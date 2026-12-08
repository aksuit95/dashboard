import { localDate, shiftDate } from "@/lib/market/market-hours";
import { hasKrxCalendar, KR_HOLIDAYS, KR_UNCONFIRMED, krxCloseReadyAt, krxCloseTime } from "@/config/market-calendar";

/** Use the local cutoff, defaulting to the 16:00 publication time. */
export function minerviniSession(now = new Date(), cutoffMinutes = 16 * 60): string {
  const today = localDate(now.getTime());
  for (let i = 0; i < 15; i++) {
    const date = shiftDate(today, -i);
    if (!hasKrxCalendar(date)) throw new Error("한국 거래 캘린더 업데이트 필요");
    const weekday = new Date(date + "T12:00:00Z").getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !KR_HOLIDAYS[date] && now.getTime() >= krxCloseReadyAt(date, cutoffMinutes)) {
      if (KR_UNCONFIRMED[date] && krxCloseTime(date) === "15:30") throw new Error(`${date} 특별 운영시간 확인 필요`);
      return date;
    }
  }
  throw new Error("최근 한국 거래일 확인 실패");
}
