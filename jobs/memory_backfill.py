"""One-time extension of the initial board, preserving the timestamped series."""
import calendar
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from memory_prices import BOARD, PRODUCTS, csv, json, sys, seed


def backfill(board, archive, monthly):
    for key, (name, _) in PRODUCTS.items():
        if not name:
            continue
        group = "DRAM_CHIP" if key.startswith("dram") else "FLASH_CHIP"
        points = archive["series"][f"DRAMX:{group}:{name}"]["points"]
        series = board[key]["spot"]
        cutoff = min(series)
        overlap = [(series[d]["usd"], price) for d, price in points if d in series]
        if len(overlap) < 3 or sum(a == b for a, b in overlap) < len(overlap) * .9:
            raise ValueError(f"Spot history mismatch: {name}")
        for day, price in points:
            date.fromisoformat(day)
            if day < cutoff:
                if not 0 < price < 1e6:
                    raise ValueError(day)
                series[day] = {"time": day, "usd": price, "source": "memory-spot"}

    for key, column in [("dram8", "ddr4_8gb"), ("flash128", "nand_128gb_mlc")]:
        series = board[key]["contract"]
        known = {d[:7]: p["usd"] for d, p in series.items()}
        for row in monthly:
            month = row["month"]
            price = Decimal(row[column])
            if not 0 < price < 1000000:
                raise ValueError(month)
            if month in known:
                if Decimal(str(known[month])).quantize(Decimal(".01"), ROUND_HALF_UP) != price:
                    raise ValueError(f"Contract history mismatch: {month}")
                continue
            year, number = map(int, month.split("-"))
            # Month end is a plotting coordinate, not an observed publication date.
            day = date(year, number, calendar.monthrange(year, number)[1])
            series[day.isoformat()] = {"time": month, "usd": float(price), "source": row["url"]}


if __name__ == "__main__":
    board = json.loads(BOARD.read_text())
    seed(board, sys.argv[1])
    with open(sys.argv[2], encoding="utf8") as spots, open(sys.argv[3], encoding="utf-8-sig") as contracts:
        backfill(board, json.load(spots), list(csv.DictReader(contracts)))
    BOARD.write_text(json.dumps(board, sort_keys=True, indent=2) + "\n", encoding="utf-8")
