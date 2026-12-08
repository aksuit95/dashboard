"""US equities calendar shared by the dashboard's collectors."""
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
import re


_CALENDAR_PATH = Path(__file__).resolve().parents[1] / 'config/market-calendar.ts'


@dataclass(frozen=True)
class UsMarketCalendar:
    holidays: frozenset[str]
    early_closes: frozenset[str]

    def regular_close_time(self, day: date) -> time:
        return time(13 if day.isoformat() in self.early_closes else 16)


def read_us_market_calendar() -> UsMarketCalendar:
    text = _CALENDAR_PATH.read_text(encoding='utf-8')
    holiday_section = text.split('export const US_HOLIDAYS', 1)[1].split('};', 1)[0]
    early_close_section = text.split('export const US_EARLY_CLOSE', 1)[1].split(';', 1)[0]
    holidays = frozenset(re.findall(r'"(\d{4}-\d{2}-\d{2})"\s*:', holiday_section))
    early_closes = frozenset(re.findall(r'"(\d{4}-\d{2}-\d{2})"', early_close_section))
    return UsMarketCalendar(holidays, early_closes)


def eastern_time(now: datetime) -> datetime:
    # Use US daylight-saving rules on Windows hosts without IANA timezone data.
    utc = now.astimezone(timezone.utc)
    march = datetime(utc.year, 3, 1, tzinfo=timezone.utc)
    november = datetime(utc.year, 11, 1, tzinfo=timezone.utc)
    start = march + timedelta(days=(6 - march.weekday()) % 7 + 7, hours=7)
    end = november + timedelta(days=(6 - november.weekday()) % 7, hours=6)
    offset = timedelta(hours=-4 if start <= utc < end else -5)
    return utc.astimezone(timezone(offset))


def latest_completed_session(clock: datetime, calendar: UsMarketCalendar, *, fixed_close: time | None = None) -> date:
    years = {int(holiday[:4]) for holiday in calendar.holidays}
    cutoff = fixed_close if fixed_close is not None else calendar.regular_close_time(clock.date())
    day = clock.date() - timedelta(days=clock.time() < cutoff)
    for _ in range(15):
        if day.year not in years:
            raise ValueError('미국 거래 캘린더 업데이트 필요')
        if day.weekday() < 5 and day.isoformat() not in calendar.holidays:
            return day
        day -= timedelta(days=1)
    raise ValueError('최근 미국 거래일 확인 실패')
