"""Collect public DRAMeXchange averages. Run from the repository root."""
import calendar
import csv
import json
import re
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path
from urllib.request import Request, urlopen

BOARD = Path("data/memory/board.json")
BASE = "https://www.dramexchange.com/"
DIE_URL = "https://market.vlsi.kr/ko/markets/memory/ddr5-16gb-die/"
PRODUCTS = {
    "dram5": ("DDR5 16Gb (2Gx8) 4800/5600", None),
    "dram8": ("DDR4 8Gb (1Gx8) 3200", "DDR4 8Gb 1Gx8"),
    "dram16": ("DDR4 16Gb (2Gx8) 3200", "DDR4 16Gb 2Gx8"),
    "flash128": (None, "NAND 128Gb 16Gx8 MLC"),
    "flash64": ("MLC 64Gb 8GBx8", "NAND 64Gb 8Gx8 MLC"),
    "flash32": ("MLC 32Gb 4GBx8", "NAND 32Gb 4Gx8 MLC"),
}
TZ = timezone(timedelta(hours=8))


def record(board, key, kind, stamp, price, low, high):
    time = datetime.fromisoformat(stamp)
    if time.tzinfo is None or time > datetime.now(TZ) or not 0 < float(low) <= float(price) <= float(high) < 1e6:
        raise ValueError((key, stamp, price))
    day = time.astimezone(TZ).date().isoformat()
    series = board.setdefault(key, {}).setdefault(kind, {})
    if day not in series or datetime.fromisoformat(series[day]["time"]) <= time:
        series[day] = {"time": time.isoformat(), "usd": float(price)}


def seed(board, path):
    with open(path, encoding="utf-8-sig") as file:
        for row in csv.DictReader(file):
            for key, names in PRODUCTS.items():
                for kind, name in zip(("spot", "contract"), names):
                    if row["item"] == name and row["table"] == f"{key.rstrip('0123456789')}_{kind}":
                        record(board, key, kind, row["updated"], row["avg"], row["low"], row["high"])


def collect(board, read):
    html = read("")
    for family in ("Dram", "Flash"):
        contracts = json.loads(read("Home/HomePrice?Source=National" + family + "Contract"))
        for key, (spot, contract) in PRODUCTS.items():
            if not key.startswith(family.lower()):
                continue
            if contract is not None:
                row = next(r for r in contracts if " ".join(r["show_name"].split()).replace(
                    "Speedns", "MLC" if r["Apptype"] == "M" else "") == contract)
                record(board, key, "contract", row["show_day"] + "+08:00",
                       row["show_avg"], row["show_lo"], row["show_hi"])
            if spot is None:
                continue
            before, after = html.split(spot, 1)
            header = before.rsplit('class="tab_time"', 1)[1]
            date = re.search(r"Last Update:\s*(\w{3}\.\s*\d+\s+\d{4}\s+\d+:\d+) \(GMT\+8\)", header)[1]
            timestamp = datetime.strptime(date.replace(". ", "."), "%b.%d %Y %H:%M").replace(tzinfo=TZ)
            cells = re.findall(r"<td[^>]*>\s*([\d.]+)\s*</td>", after.split("</tr>", 1)[0])
            _, _, high, low, avg = cells
            record(board, key, "spot", timestamp.isoformat(), avg, low, high)


def add_die_months(board, html):
    """Append reported USD/chip months only. Preserve curated precision and sources."""
    if "DDR5 16Gb Die" not in html:
        raise ValueError("Unexpected chip series")
    rows = re.findall(
        r"<tr>\s*<td>(\d{4}-\d{2})</td>\s*<td[^>]*>([\d.]+) USD / chip</td>\s*<td>보고됨</td>",
        html,
    )
    if not rows:
        raise ValueError("No reported DDR5 chip observations")
    pending = {}
    for month, value in rows:
        year, number = map(int, month.split("-"))
        day = f"{month}-{calendar.monthrange(year, number)[1]}"
        if not 0 < float(value) < 1e6 or day > datetime.now(TZ).date().isoformat() or day in pending:
            raise ValueError(month)
        pending[day] = {"time": month, "usd": float(value), "source": DIE_URL}
    series = board["dram5"].setdefault("chipContract", {})
    for day, point in pending.items():
        series.setdefault(day, point)


def fetch(path):
    with urlopen(BASE + path, timeout=25) as response:
        return response.read().decode("utf-8-sig")


if __name__ == "__main__":
    board = json.loads(BOARD.read_text()) if BOARD.exists() else {}
    if len(sys.argv) > 1:
        seed(board, sys.argv[1])
    collect(board, fetch)
    try:
        request = Request(DIE_URL, headers={
            "User-Agent": "KR-Research-Dashboard/1.0 (DDR5 monthly price tracker)",
            "Accept": "text/html",
        })
        with urlopen(request, timeout=25) as response:
            add_die_months(board, response.read().decode("utf-8-sig"))
    except (OSError, ValueError) as error:
        if not board["dram5"].get("chipContract"):
            raise
        print(f"::warning::DDR5 chip contract update failed: {error}", file=sys.stderr)
    BOARD.parent.mkdir(parents=True, exist_ok=True)
    BOARD.write_text(json.dumps(board, sort_keys=True, indent=2) + "\n", encoding="utf-8")
