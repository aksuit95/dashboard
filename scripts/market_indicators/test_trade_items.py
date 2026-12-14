import datetime as dt
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import trade_items


def xml(rows, count=None, status='00'):
    payload = ''.join('<item>' + ''.join(f'<{field}>{value}</{field}>' for field, value in row.items())
                      + '</item>' for row in rows)
    return (f'<response><header><resultCode>{status}</resultCode></header>'
            f'<body><items>{payload}</items><totalCount>{len(rows) if count is None else count}</totalCount>'
            '</body></response>')


class TradeItemsTest(unittest.TestCase):
    def test_parse_skips_total_and_keeps_missing_and_zero_distinct(self):
        result = trade_items.parse_response(xml([
            dict(year='2026.10', hsCode='854232', expDlr='12,340', impDlr='0'),
            dict(year='2026.11', hsCode='854232', expDlr='-', impDlr='20'),
            dict(year='총계', hsCode='-', expDlr='12,340', impDlr='20'),
        ]), '854232', ['202610', '202611'])
        self.assertEqual(result['202610'], dict(month='2026-10', exports=12340, imports=0))
        self.assertEqual(result['202611'], dict(month='2026-11', exports=None, imports=20))

    def test_rejects_wrong_codes_duplicates_truncation_and_error_results(self):
        row = dict(year='2026.10', hsCode='8542', expDlr=1, impDlr=2)
        for payload in [xml([row, row]), xml([row], count=2), xml([dict(row, hsCode='854232')]),
                        xml([dict(row, year='2026.09')]), xml([], status='30')]:
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                trade_items.parse_response(payload, '8542', ['202610'])

    def test_aggregates_disjoint_hsk_codes_and_verifies_api_total(self):
        first = dict(year='2026.10', hsCode='8542321010', expDlr='30', impDlr='0')
        second = dict(first, hsCode='8542321030', expDlr='70', impDlr='5')
        total = dict(first, year='총계', hsCode='-', expDlr='100', impDlr='5')
        expected = dict(month='2026-10', exports=100, imports=5)
        self.assertEqual(trade_items.parse_response(xml([first, second, total]), '854232', ['202610'])['202610'], expected)
        for rows in [[first, second, dict(total, expDlr='101')], [first, dict(second, hsCode='854232')],
                     [first, dict(second, hsCode='8542311000')]]:
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                trade_items.parse_response(xml(rows), '854232', ['202610'])

    def test_backfills_then_revisits_recent_months_and_never_saves_partial_failure(self):
        today = dt.date(2026, 12, 14)

        def fake_fetch(code, periods, key):
            return {p: dict(month=p[:4] + '-' + p[4:], exports=123, imports=45) for p in periods}

        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            config = root / 'config.json'
            dest = root / 'snapshot.json'
            config.write_text('[{"code":"8542"},{"code":"8703"}]', encoding='utf-8')
            with patch.object(trade_items, 'CONFIG', config), patch.object(trade_items, 'DEST', dest), \
                    patch.object(trade_items, 'fetch', side_effect=fake_fetch) as fetch:
                trade_items.collect(today, 'test-key')
                previous = dest.read_bytes()
                self.assertEqual(len(json.loads(previous)['items'][0]['points']), 60)
                self.assertEqual(fetch.call_count, 10)
                fetch.reset_mock()
                trade_items.collect(today, 'test-key')
                self.assertEqual(fetch.call_count, 2)
                fetch.side_effect = [{}, ValueError('API error')]
                with self.assertRaises(ValueError):
                    trade_items.collect(today, 'test-key')
                self.assertEqual(dest.read_bytes(), previous)
