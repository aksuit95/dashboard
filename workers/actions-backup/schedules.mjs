import { CALENDAR_YEAR, KR_HOLIDAYS, KR_UNCONFIRMED, US_EARLY_CLOSE, US_HOLIDAYS, US_TREASURY_HOLIDAYS, krxCloseTime } from "../../config/market-calendar.ts";
import { calendarCollectionTime } from "../../config/calendar-collection.ts";
import { etfCollectionTime } from "../../config/etf-collection.ts";

export const cron = "*/5 * * * *";
const minuteMs = 60_000;
const newYork = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const at = (h, m = 0) => h * 60 + m;
const weekday = date => new Date(`${date}T12:00:00Z`).getUTCDay();
const businessDay = date => weekday(date) >= 1 && weekday(date) <= 5;
const dayBefore = date => new Date(Date.parse(`${date}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const krReviewed = date => date.startsWith(`${CALENDAR_YEAR}-`) && !KR_UNCONFIRMED[date];
const usCalendarYears = new Set(Object.keys(US_HOLIDAYS).map(date => date.slice(0, 4)));
const usReviewed = date => usCalendarYears.has(date.slice(0, 4));
const cashHoliday = date => Boolean(US_HOLIDAYS[date]);
const treasuryHoliday = date => US_TREASURY_HOLIDAYS.has(date);
const krHoliday = date => Boolean(KR_HOLIDAYS[date]);

function lastTradingDay(date, isHoliday, reviewed) {
  while (!businessDay(date) || isHoliday(date)) date = dayBefore(date);
  return reviewed(date) ? date : null;
}

export function dueChecks(scheduledTime) {
  const seoul = new Date(scheduledTime + 9 * 3_600_000);
  const date = seoul.toISOString().slice(0, 10);
  const minute = at(seoul.getUTCHours(), seoul.getUTCMinutes());
  const results = [];

  function add(workflow, group, original, check, { inputs, delay = 20, window = 25, clock = minute } = {}) {
    const elapsed = clock - original;
    if (elapsed < delay || elapsed >= delay + window) return;
    const round = scheduledTime - elapsed * minuteMs;
    results.push({ workflow: `${workflow}.yml`, group, original: round, fallbackStart: round + delay * minuteMs, check, inputs });
  }

  const kr = krReviewed(date) && businessDay(date) && !krHoliday(date);
  const closeCompleted = kr && scheduledTime >= Date.parse(`${date}T${krxCloseTime(date)}:00+09:00`);
  const precedingKr = () => lastTradingDay(dayBefore(date), krHoliday, krReviewed);
  const eveningCheck = Date.parse(`${date}T20:10:00+09:00`);
  if (closeCompleted) {
    add("stock-radar-daily", "sector-daily-production", at(18), { kind: "radar", date });
    add("market-liquidity-daily", "market-liquidity-production", at(18, 30), { kind: "liquidity", date });
    add("short-selling-daily", "short-selling-daily", at(20), { kind: "short", date, universe: "kospi200" }, { window: 220 });
    add("short-selling-kosdaq150-daily", "short-selling-daily", at(20), { kind: "short", date, universe: "kosdaq150" }, { delay: 30, window: 210 });
    const previous = precedingKr();
    if (previous) add("market-liquidity-kofia", "market-liquidity-kofia", at(21, 20), {
      kind: "kofia", date: previous, cutoff: Date.parse(`${date}T18:30:00+09:00`),
    });
  }
  // The original 08:20 recovery covers the preceding evening (Monday through Friday mornings).
  if (businessDay(date) && minute >= at(8, 40) && minute < at(9, 5)) {
    const previous = precedingKr();
    if (previous) add("stock-radar-daily", "sector-daily-production", at(8, 20), { kind: "radar", date: previous });
  }
  if (businessDay(date)) {
    add("market-alerts", "market-alerts", at(21, 10), { kind: "alerts", cutoff: eveningCheck }, { inputs: { skip_if_fresh: true } });
  }

  const etfRound = at(etfCollectionTime.hour, etfCollectionTime.minute);
  const etfReviewed = day => krReviewed(day) || krxCloseTime(day) === "16:30";
  if (minute >= etfRound + 20 && minute < etfRound + 45 && businessDay(date) && !krHoliday(date) && etfReviewed(date)) {
    const expected = lastTradingDay(dayBefore(date), krHoliday, etfReviewed);
    if (expected) add("etf-holdings-daily", "etf-holdings-publication", etfRound, { kind: "etf", date: expected }, {
      inputs: { scheduled_backup: true },
    });
  }
  add("pension-disclosures", "pension-disclosures-production", at(18, 30), { kind: "pension", month: date.slice(0, 7) });
  add("events-daily", "events-daily-production", at(calendarCollectionTime.hour, calendarCollectionTime.minute), { kind: "events" });

  if (minute >= at(3, 30) && minute < at(12)) {
    const parts = Object.fromEntries(newYork.formatToParts(scheduledTime).map(part => [part.type, part.value]));
    const usDate = `${parts.year}-${parts.month}-${parts.day}`;
    const usMinute = at(Number(parts.hour), Number(parts.minute));
    if (!usReviewed(usDate) || !businessDay(usDate)) return results;
    const cash = !cashHoliday(usDate);
    if (cash) {
      const early = US_EARLY_CLOSE.has(usDate);
      for (const hour of early ? [13, 16, 17] : [16, 17]) {
        add("proxy-us-close", "sector-daily-production", at(hour, 25), { kind: "proxy", date: usDate }, { clock: usMinute });
      }
      add("us-sector-daily", "us-sector-publication", at(6, 40), { kind: "usSector", date: usDate }, { inputs: { skip_if_current: true } });
    }
  }

  // From 09:00 through the final 13:00 KST round, the prior KST date is
  // the latest possible completed New York session, even after midnight ET in summer.
  const completedUsDate = dayBefore(date);
  if (minute >= at(9) && minute < at(14) && usReviewed(completedUsDate) && businessDay(completedUsDate)) {
    for (const hour of [9, 10, 11, 12, 13]) {
      const cashDate = hour <= 11 && !cashHoliday(completedUsDate) ? completedUsDate : null;
      const treasuryDate = hour >= 11 && !treasuryHoliday(completedUsDate) ? completedUsDate : null;
      if (!cashDate && !treasuryDate) continue;
      const proxy = hour === 9 && !!cashDate;
      let scope = proxy ? "indexes-and-proxy" : "indexes";
      if (treasuryDate) scope = cashDate ? "indexes-and-treasury" : "treasury";
      add("market-indicators-us", "sector-daily-production", at(hour), {
        kind: "indicators", cashDate, treasuryDate, proxy,
      }, { inputs: { scope } });
    }
  }
  return results;
}
