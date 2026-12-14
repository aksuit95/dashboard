import datetime as dt
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import trade


class TradeTest(unittest.TestCase):
    def test_customs_totals_only(self):
        row = dict(TIME='202502', ITEM_CODE1='T002', ITEM_NAME1='수출금액',
                   STAT_CODE='901Y118', UNIT_NAME='천불', DATA_VALUE='300')
        imports = dict(row, ITEM_CODE1='T004', ITEM_NAME1='수입금액', DATA_VALUE='200')
        self.assertEqual(trade.parse([imports, row], ['202502'])['202502'],
                         dict(month='2025-02', exports=300000, imports=200000))
        for invalid in [[], [row], [dict(imports, UNIT_NAME='원')],
                        [dict(imports, TIME='202503')], [dict(imports, DATA_VALUE='0')]]:
            with self.assertRaises(ValueError):
                trade.parse([row, *invalid], ['202502'])

    @patch('trade.time.sleep')
    @patch('trade.fetch')
    def test_revises_recent_months_and_preserves_last_good_snapshot(self, fetch, sleep):
        with tempfile.TemporaryDirectory() as tmp, patch.object(trade, 'DEST', Path(tmp) / 'trade.json'):
            today = dt.date(2026, 12, 14)
            fetch.side_effect = lambda periods: {p: dict(month=p[:4] + '-' + p[4:], exports=300, imports=200) for p in periods}
            trade.collect(today)
            data = json.loads(trade.DEST.read_text(encoding='utf8'))
            self.assertEqual(len(data['points']), 64)
            self.assertEqual(data['points'][-1]['month'], '2026-11')
            fetch.reset_mock()
            trade.collect(today)
            self.assertEqual(fetch.call_count, 2)
            fetch.side_effect = lambda p: {}
            with self.assertRaises(ValueError):
                trade.collect(today)
            self.assertEqual(json.loads(trade.DEST.read_text(encoding='utf8')), data)
