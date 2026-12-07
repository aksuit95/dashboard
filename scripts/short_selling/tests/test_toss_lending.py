import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from scripts.short_selling.toss_lending import parse_records, publish_lending

class TossLendingTests(unittest.TestCase):
    def test_independent_snapshot_contains_only_consecutive_balances_with_dated_shares(self):
        day, previous = "2026-12-07", "2026-12-04"
        observations = {
            (day, "005930"): {"quantity": 250, "updated_at": day + "T19:00:00+09:00"},
            (previous, "005930"): {"quantity": 100, "updated_at": previous + "T19:00:00+09:00"},
            (day, "000660"): {"quantity": 700, "updated_at": day + "T19:00:00+09:00"},
        }
        with TemporaryDirectory() as temp:
            path = Path(temp)
            publish_lending(path, "kospi200", observations, {day: {"005930": 2000, "000660": 3000}},
                            [day, previous], day + "T23:30:00+09:00")
            saved = json.loads((path / "lending.json").read_text(encoding="utf-8"))
        self.assertEqual([(row["code"], row["quantity"] - row["previousQuantity"], row["listedShares"])
                          for row in saved["rows"]], [("005930", 150, 2000)])

    def test_quantity_and_source_time(self):
        payload = {'result': {'records': [{'date': '2026-11-05', 'updatedAt': '2026-11-05T19:00:30+09:00', 'balanceQuantity': '81718770'}]}}
        result = parse_records(payload, '005930', '2026-01-01', '2026-11-05')
        self.assertEqual(result['2026-11-05', '005930']['quantity'], 81718770)
        self.assertEqual(result['2026-11-05', '005930']['updated_at'], '2026-11-05T19:00:30+09:00')

    def test_rejects_invalid_and_duplicate_records(self):
        row = {'date': '2026-11-05', 'updatedAt': '2026-11-05T19:00:30+09:00', 'balanceQuantity': '10'}
        with self.assertRaises(ValueError):
            parse_records({'result': {'records': [row, row]}}, '005930', '2026-01-01', '2026-11-05')
        with self.assertRaises(ValueError):
            parse_records({'result': {'records': [{**row, 'balanceQuantity': '-1'}]}}, '005930', '2026-01-01', '2026-11-05')
