"""Shared KRX schedule for Python collectors and the TypeScript dashboard."""
import datetime as dt
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
KST = dt.timezone(dt.timedelta(hours=9))
LATE_CLOSES = frozenset(json.loads((ROOT / "config/krx-late-closes.json").read_text(encoding="utf-8")))


def close_time(day):
    return "16:30" if day in LATE_CLOSES else "15:30"


def reviewed_calendar():
    text = (ROOT / "config/market-calendar.ts").read_text(encoding="utf-8")
    supported = re.search(r"export const KR_CALENDAR_YEARS\s*=\s*\[([^\]]+)\]", text)
    if not supported:
        raise ValueError("Reviewed KRX calendar years are missing")
    years = {int(year) for year in supported.group(1).split(",") if year.strip()}

    def dates(name):
        section = text.split("export const " + name, 1)[1].split("};", 1)[0]
        return set(re.findall(r'"(\d{4}-\d{2}-\d{2})"\s*:', section))

    return years, dates("KR_HOLIDAYS"), dates("KR_UNCONFIRMED")


def completed_session(now=None, cutoff=dt.time(16)):
    clock = (now or dt.datetime.now(KST)).astimezone(KST)
    years, holidays, unconfirmed = reviewed_calendar()
    day = clock.date()
    for _ in range(15):
        value = day.isoformat()
        if day.year not in years:
            raise ValueError("Reviewed KRX calendar must be updated")
        ready = max(cutoff, dt.time.fromisoformat(close_time(value)))
        if day.weekday() < 5 and value not in holidays and (day < clock.date() or clock.time() >= ready):
            if value in unconfirmed and value not in LATE_CLOSES:
                raise ValueError(f"{value} 특별 운영시간 확인 필요")
            return day
        day -= dt.timedelta(days=1)
    raise ValueError("No completed session in reviewed KRX calendar")
