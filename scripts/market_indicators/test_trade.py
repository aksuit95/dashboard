import datetime as dt
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import trade
from test_trade_items import xml


class TradeTest(unittest.TestCase):
    def test_monthly_aggregate_verified_against_exhaustive_hs_detail(self):
        row = dict(year='2026.11', hsCode='8542311000', expDlr='300', impDlr='200')
        another = dict(row, hsCode='8703101000', expDlr='1,700', impDlr='0')
        summary = dict(row, year='총계', hsCode='-', expDlr='2,000')
        self.assertEqual(trade.parse_total(xml([row, another, summary]), '202611'),
                         dict(month='2026-11', exports=2000, imports=200))
        self.assertIsNone(trade.parse_total(xml([], status='03'), '202611'))
        for invalid in [[row, summary], [row, another, summary, summary], [row, another, another, summary],
                        [dict(row, year='2026.10'), another, summary], [row, another]]:
            with self.subTest(rows=invalid), self.assertRaises(ValueError):
                trade.parse_total(xml(invalid), '202611')

    @patch('trade.fetch')
    def test_migration_refetches_all_months_and_preserves_last_good_snapshot(self, fetch):
        with tempfile.TemporaryDirectory() as tmp, patch.object(trade, 'DEST', Path(tmp) / 'trade.json'):
            today = dt.date(2026, 12, 14)
            old = dict(source=trade.PREVIOUS_SOURCE, unit='USD',
                       points=[dict(month='2026-10', exports=1, imports=1)])
            trade.DEST.write_text(json.dumps(old), encoding='utf-8')
            fetch.side_effect = lambda p, key: dict(month=p[:4] + '-' + p[4:], exports=300, imports=200)
            trade.collect(today, 'test-key')
            self.assertEqual(fetch.call_count, 64)
            data = json.loads(trade.DEST.read_text(encoding='utf-8'))
            self.assertEqual(data['source'], trade.SOURCE)
            self.assertEqual(data['points'][-1]['month'], '2026-11')
            self.assertEqual(data['points'][-2]['exports'], 300)
            fetch.reset_mock()
            trade.collect(today, 'test-key')
            self.assertEqual(fetch.call_count, 6)
            fetch.side_effect = lambda p, key: None
            with self.assertRaises(ValueError):
                trade.collect(today, 'test-key')
            self.assertEqual(json.loads(trade.DEST.read_text(encoding='utf-8')), data)
