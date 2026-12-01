import unittest
import json
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scripts.short_selling.market_alerts import fetch, has_current_snapshot


class Response:
    def __init__(self, value):
        self.value = value

    def raise_for_status(self):
        pass

    def json(self):
        return self.value


class Session:
    def __init__(self, pages):
        self.pages = pages

    def get(self, url, params, **kwargs):
        return Response(self.pages.get((params['orderType'], params.get('alertType'), params['startIdx']), []))


class MarketAlertTests(unittest.TestCase):
    @patch('scripts.short_selling.market_alerts.time.sleep')
    def test_collects_all_alert_levels_and_pages(self, _sleep):
        first = [{'itemcode': f'{i:06d}', 'marketAlertType': '01'} for i in range(100)]
        pages = {('marketAlertType', '01', 0): first, ('marketAlertType', '01', 1): [{'itemcode': '000100', 'marketAlertType': '01'}],
                 ('marketAlertType', '02', 0): [{'itemcode': '0126Z0', 'marketAlertType': '02', 'itemname': '테스트', 'sosok': '1'}],
                 ('statusTag', None, 0): [{'itemcode': '0126Z0', 'manageStatusGb': '1'}, {'itemcode': '001527', 'manageStatusGb': '2', 'itemname': '우선주', 'sosok': '0'}, {'itemcode': '208640', 'manageStatusGb': '4'}],
                 ('tradeStopYn', None, 0): [{'itemcode': '0126Z0', 'tradeStopYn': 'Y'}]}
        snapshot = fetch(Session(pages))
        self.assertEqual(len(snapshot['alerts']), 104)
        self.assertEqual(snapshot['alerts']['000100'], ['투자주의'])
        self.assertEqual(snapshot['alerts']['0126Z0'], ['투자경고', '관리', '거래정지'])
        self.assertEqual(snapshot['alerts']['001527'], ['관리'])
        self.assertEqual(snapshot['alerts']['208640'], ['관리'])
        self.assertEqual(snapshot['securities']['001527'], {'name': '우선주', 'market': 'KOSPI'})
        self.assertEqual(snapshot['securities']['0126Z0'], {'name': '테스트', 'market': 'KOSDAQ'})
        self.assertTrue(snapshot['observed_at'].endswith('+09:00'))

    @patch('scripts.short_selling.market_alerts.time.sleep')
    def test_rejects_changed_or_ignored_filter(self, _sleep):
        with self.assertRaises(ValueError):
            fetch(Session({('marketAlertType', '01', 0): [{'itemcode': '005930', 'marketAlertType': '02'}]}))
        with self.assertRaises(ValueError):
            fetch(Session({('marketAlertType', '01', 0): [{'itemcode': 'bad', 'marketAlertType': '01'}]}))
        with self.assertRaises(ValueError):
            fetch(Session({('tradeStopYn', None, 0): [{'itemcode': '005930', 'tradeStopYn': 'N'}]}))
        with self.assertRaisesRegex(ValueError, "statusTag/- page=0"):
            fetch(Session({('statusTag', None, 0): [{'itemcode': '005930', 'manageStatusGb': '0'}]}))
        with self.assertRaisesRegex(ValueError, "all five alert categories"):
            fetch(Session({}))

    def test_retry_skips_only_a_snapshot_from_the_current_slot(self):
        with TemporaryDirectory() as directory:
            file = Path(directory) / "alerts.json"
            now = datetime.fromisoformat("2026-12-01T21:10:00+09:00")
            self.assertFalse(has_current_snapshot(file, now))
            for observed, expected in (
                ("2026-12-01T20:12:00+09:00", True),
                ("2026-12-01T19:59:00+09:00", False),
                ("2026-11-30T21:00:00+09:00", False),
                ("2026-12-01T22:00:00+09:00", False),
            ):
                with self.subTest(observed=observed):
                    file.write_text(json.dumps({"schema_version": "market-alerts.v2", "observed_at": observed, "alerts": {"208640": ["관리"]}}), encoding="utf-8")
                    self.assertEqual(has_current_snapshot(file, now), expected)
