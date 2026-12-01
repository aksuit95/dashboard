"""Collect a timestamped Naver market-alert snapshot; no stock prices are used."""
import argparse
import json
import os
import re
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[2]
URL = "https://stock.naver.com/api/domestic/market/stock/default"
LABELS = {"01": "투자주의", "02": "투자경고", "03": "투자위험"}
MANAGEMENT_CODES = ("1", "2", "3", "4")
KST = timezone(timedelta(hours=9))


class MarketAlertError(ValueError):
    """A request or data validation failure safe to include in diagnostics."""


def fetch(session):
    alerts = {}
    securities = {}
    queries = [("marketAlertType", kind, label) for kind, label in LABELS.items()]
    queries += [("statusTag", None, "관리"), ("tradeStopYn", None, "거래정지")]
    for order, kind, label in queries:
        seen = set()
        for page in range(100):
            time.sleep(0.3)
            params = {"tradeType": "KRX", "marketType": "ALL", "orderType": order, "startIdx": page, "pageSize": 100}
            if kind is not None:
                params["alertType"] = kind
            context = f"{order}/{kind or '-'} page={page}"
            try:
                response = session.get(URL, params=params, timeout=25, headers={"User-Agent": "Mozilla/5.0"})
                response.raise_for_status()
                rows = response.json()
            except requests.HTTPError as exc:
                raise MarketAlertError(f"{context}: HTTP {exc.response.status_code}") from exc
            except (requests.RequestException, ValueError) as exc:
                raise MarketAlertError(f"{context}: {type(exc).__name__}") from exc
            if not isinstance(rows, list) or len(rows) > 100:
                raise MarketAlertError(f"{context}: unexpected response shape")
            for row in rows:
                code = row.get("itemcode") if isinstance(row, dict) else None
                if not isinstance(code, str) or not re.fullmatch(r"[0-9A-Z]{6}", code) or code in seen:
                    raise MarketAlertError(f"{context}: invalid or duplicate alert row")
                if order == "marketAlertType" and row.get("marketAlertType") != kind:
                    raise MarketAlertError(f"{context}: market alert filter mismatch for {code}")
                # KIND confirms management designation for status 2 (001527) and status 4 (208640).
                if order == "statusTag" and row.get("manageStatusGb") not in MANAGEMENT_CODES:
                    raise MarketAlertError(f"{context}: unrecognized management status for {code}")
                if order == "tradeStopYn" and row.get("tradeStopYn") != "Y":
                    raise MarketAlertError(f"{context}: trading halt filter mismatch for {code}")
                name = row.get("itemname")
                market = {"0": "KOSPI", "1": "KOSDAQ"}.get(row.get("sosok"))
                entry = securities.setdefault(code, {"name": None, "market": None})
                if isinstance(name, str) and name.strip():
                    entry["name"] = name.strip()
                if market:
                    entry["market"] = market
                seen.add(code)
                alerts.setdefault(code, []).append(label)
            if len(rows) < 100:
                break
        else:
            raise MarketAlertError(f"{order}/{kind or '-'}: incomplete pagination")
    if not alerts:
        raise MarketAlertError("all five alert categories returned empty")
    return {"schema_version": "market-alerts.v2", "source": "네이버페이 증권 관리·거래정지·시장경보 목록", "source_url": "https://stock.naver.com/market/stock/kr/management/investmentAlert", "observed_at": datetime.now(KST).isoformat(), "alerts": alerts, "securities": securities}


def has_current_snapshot(target, now):
    cutoff = now.replace(hour=20, minute=10, second=0, microsecond=0)
    if now < cutoff:
        cutoff -= timedelta(days=1)
    while cutoff.weekday() >= 5:
        cutoff -= timedelta(days=1)
    try:
        saved = json.loads(target.read_text(encoding="utf-8"))
        return (saved.get("schema_version") == "market-alerts.v2"
                and bool(saved.get("alerts"))
                and cutoff <= datetime.fromisoformat(saved["observed_at"]) <= now)
    except (OSError, AttributeError, KeyError, TypeError, ValueError):
        return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default=str(ROOT / "data/market_alerts.json"))
    parser.add_argument("--skip-if-fresh", action="store_true", help="Skip retry if the latest weekday 20:10 KST snapshot exists")
    args = parser.parse_args()
    target = Path(args.output)
    if args.skip_if_fresh and has_current_snapshot(target, datetime.now(KST)):
        print(json.dumps({"event": "market_alerts_already_current"}))
        return 0
    try:
        for attempt in range(1, 4):
            try:
                with requests.Session() as session:
                    snapshot = fetch(session)
                break
            except MarketAlertError as exc:
                print(json.dumps({"event": "market_alerts_attempt_failed", "attempt": attempt, "reason": str(exc)}), file=sys.stderr)
                if attempt == 3:
                    raise
                time.sleep(3 * attempt)
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=target.parent, delete=False) as handle:
            temp = Path(handle.name)
            json.dump(snapshot, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
        try:
            os.replace(temp, target)
        finally:
            temp.unlink(missing_ok=True)
        print(json.dumps({"event": "market_alerts_published", "observed_at": snapshot["observed_at"], "count": len(snapshot["alerts"])}, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"event": "market_alerts_failed_previous_preserved", "error_type": type(exc).__name__}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
