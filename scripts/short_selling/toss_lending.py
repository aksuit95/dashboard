"""Update saved short-selling snapshots with Toss securities-lending records."""
import json
import argparse
import os
import time
import urllib.parse
import urllib.request
import urllib.error
from datetime import date, datetime, time as clock_time, timedelta
from pathlib import Path

from .collect import dump, log, publish, read_previous
from .model import build
from .sources import KST, ROOT, completed_day, load_env

ORIGIN = "https://openapi.tossinvest.com"
NAVER_KRX = "https://stock.naver.com/api/securityService/integration/price"


def parse_records(payload, code, start, end):
    result = payload.get("result")
    if not isinstance(result, dict) or not isinstance(result.get("records"), list):
        raise ValueError("Invalid Toss lending response")
    output = {}
    for record in result["records"]:
        day = date.fromisoformat(record["date"]).isoformat()
        updated = datetime.fromisoformat(record["updatedAt"].replace("Z", "+00:00"))
        quantity = record["balanceQuantity"]
        if updated.tzinfo is None or isinstance(quantity, bool) or not str(quantity).isdigit():
            raise ValueError("Invalid Toss lending record")
        if start <= day <= end:
            if (day, code) in output:
                raise ValueError("Duplicate Toss lending record")
            output[day, code] = {"quantity": int(quantity), "updated_at": updated.isoformat()}
    return output


def request_json(url, data=None, token=None):
    headers = {"User-Agent": "Mozilla/5.0"}
    if token:
        headers["Authorization"] = "Bearer " + token
    request = urllib.request.Request(url, data=data, headers=headers)
    for attempt in range(4):
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                return json.load(response)
        except urllib.error.HTTPError as exc:
            if exc.code != 429 and exc.code < 500 or attempt == 3:
                raise
            time.sleep(min(30, float(exc.headers.get("Retry-After", 2 ** attempt))))


def fetch_all(codes, start, end):
    client = os.getenv("TOSS_CLIENT_ID") or os.getenv("toss_API_KEY")
    secret = os.getenv("TOSS_CLIENT_SECRET") or os.getenv("toss_API_SECRET")
    if not client or not secret:
        raise ValueError("Toss credentials missing")
    body = urllib.parse.urlencode({"grant_type": "client_credentials", "client_id": client, "client_secret": secret}).encode()
    token = request_json(ORIGIN + "/oauth2/token", data=body)["access_token"]
    output = {}
    for i, code in enumerate(codes):
        cursor = end
        seen = set()
        while cursor:
            if cursor in seen:
                raise ValueError("Repeated Toss pagination cursor")
            seen.add(cursor)
            time.sleep(0.15)
            query = urllib.parse.urlencode({"count": 100, "until": cursor})
            try:
                payload = request_json(f"{ORIGIN}/api/v1/stocks/{code}/securities-lending?{query}", token=token)
            except urllib.error.HTTPError as exc:
                log("toss_lending_http_error", code=code, status=exc.code)
                if exc.code == 404:
                    break
                raise
            records = parse_records(payload, code, start, end)
            if output.keys() & records.keys():
                raise ValueError("Overlapping Toss pages")
            output.update(records)
            raw = payload["result"]["records"]
            next_cursor = payload["result"].get("nextUntil")
            if not raw or not next_cursor or min(r["date"] for r in raw) <= start:
                break
            date.fromisoformat(next_cursor)
            if next_cursor >= cursor:
                raise ValueError("Invalid Toss pagination cursor")
            cursor = next_cursor
        if (i + 1) % 25 == 0:
            log("toss_lending_progress", completed=i + 1, total=len(codes))
    return output


def naver_listed_shares(codes, market, day):
    """Use the dated KRX listed-share count, with price used only to check market cap."""
    shares = {}
    for index in range(0, len(codes), 100):
        batch = codes[index:index + 100]
        try:
            rows = request_json(NAVER_KRX + "?domesticKrxCodes=" + ",".join(batch)).get("domesticKrx") or {}
        except (OSError, ValueError):
            log("lending_listed_shares_unavailable", date=day, market=market)
            continue
        for code in batch:
            row = rows.get(code) or {}
            if (row.get("itemCode") != code or row.get("stockExchangeType") != market or
                    row.get("stockEndType") != "stock" or row.get("currencyType") != "KRW" or
                    not str(row.get("localTradedAt")).startswith(day + "T")):
                continue
            try:
                count, price, cap = (int(row[field]) for field in ("countOfListedStock", "currentPrice", "marketValue"))
            except (KeyError, TypeError, ValueError):
                continue
            if count > 0 and price > 0 and count * price == cap:
                shares[code] = count
    return shares


def publish_lending(target, universe, observations, shares, dates, collected):
    path = target / "lending.json"
    data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    if not (data.get("version") == 1 and data.get("source") == "TOSS_SECURITIES" and data.get("universe") == universe):
        data = {}
    rows = {(row["date"], row["code"]): row for row in data.get("rows", []) if row["date"] in dates[:-1]}
    for day, previous in zip(dates, dates[1:]):
        for code, count in shares.get(day, {}).items():
            today = observations.get((day, code))
            prior = observations.get((previous, code))
            if not today or not prior or not count or count <= 0:
                continue
            if any(datetime.fromisoformat(item["updated_at"]) > datetime.fromisoformat(collected) for item in (today, prior)):
                continue
            row = dict(code=code, date=day, previous=previous, quantity=today["quantity"], previousQuantity=prior["quantity"],
                       listedShares=count, updatedAt=today["updated_at"], previousUpdatedAt=prior["updated_at"])
            old = rows.get((day, code))
            if old and all(old.get(field) == value for field, value in row.items()):
                continue
            rows[day, code] = dict(row, collectedAt=collected)
    if not rows:
        return
    saved = dict(version=1, source="TOSS_SECURITIES", universe=universe, rows=[rows[key] for key in sorted(rows)])
    if saved == data:
        return
    temporary = path.with_suffix(".json.tmp")
    try:
        dump(temporary, saved)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    log("radar_lending_published", rows=len(rows), end=dates[0])


def update(target=ROOT / "data"):
    summary = json.loads((target / "summary.json").read_text(encoding="utf-8"))
    config = summary["config"]
    snapshots, index = read_previous(target)
    if not snapshots:
        raise ValueError("No saved short-selling data")
    codes = sorted({code for snapshot in snapshots.values() for code in snapshot["normalized"]})
    start, end = summary["period_start"], summary["as_of"]
    now = datetime.now(KST)
    completed = completed_day(now)
    dates = [completed.isoformat()]
    while len(dates) < 11:
        day = date.fromisoformat(dates[-1])
        try:
            dates.append(completed_day(datetime.combine(day, clock_time(8), KST)).isoformat())
        except ValueError:
            break
    observations = fetch_all(codes, min(start, dates[-1]), dates[0])
    if not observations:
        raise ValueError("No Toss lending records")
    universe = summary.get("universe", "kospi200")
    shares = {day: {code: row.get("listed_shares") for code, row in snapshots[day]["normalized"].items()}
              for day in dates[:-1] if day in snapshots}
    if dates[0] not in shares and dates[0] == now.date().isoformat():
        member_day = sorted(snapshots)[-1]
        shares[dates[0]] = naver_listed_shares(sorted(snapshots[member_day]["members"]),
                                              "KOSDAQ" if universe == "kosdaq150" else "KOSPI", dates[0])
    collected = datetime.now(KST).isoformat()
    publish_lending(target, universe, observations, shares, dates, collected)
    for day, snapshot in snapshots.items():
        for code, row in snapshot["normalized"].items():
            loan = observations.get((day, code))
            if loan:
                row.update(lending_quantity=loan["quantity"], lending_status="reported", lending_published_at=None,
                           lending_source="토스증권", lending_updated_at=loan["updated_at"], lending_collected_at=collected)
    files = build(snapshots, index, start, end, config, summary["collected_at"], universe=universe)
    publish(files, target)
    log("toss_lending_published", records=len(observations), codes=len(codes), collected_at=collected)


if __name__ == "__main__":
    try:
        parser = argparse.ArgumentParser()
        parser.add_argument("--output", type=Path, default=ROOT / "data")
        args = parser.parse_args()
        load_env()
        update(args.output)
    except Exception as exc:
        log("toss_lending_failed_previous_json_preserved", error_type=type(exc).__name__)
        raise SystemExit(1)
