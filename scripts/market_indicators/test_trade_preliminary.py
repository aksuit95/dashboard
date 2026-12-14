import datetime as dt
import unittest

from trade_preliminary import expected, parse


def payload(day='29', count=1):
    amounts = ''.join(f'<itemUsdAmt{i:02}>{100-i:,}</itemUsdAmt{i:02}>' for i in range(11))
    row = f'<item><priodMon>202402</priodMon><priodYear>2024</priodYear><priodDt>01~{day}</priodDt>{amounts}</item>'
    return f'<response><header><resultCode>00</resultCode></header><body><items>{row*count}</items><totalCount>{count}</totalCount></body></response>'


class PreliminaryTest(unittest.TestCase):
    def test_fields_and_units(self):
        exp, imp = [parse(payload(), ['202402'], flow)['2024-02-29'] for flow in ['exports', 'imports']]
        self.assertEqual(exp['전체상품'], 100000)
        self.assertEqual(exp['반도체'], 99000)
        self.assertEqual(exp['승용차'], 97000)
        self.assertEqual(imp['승용차'], 91000)
        self.assertEqual(imp['원유'], 98000)
        self.assertNotIn('원유', exp)

    def test_reject_bad_dates_duplicates_and_missing_values(self):
        for xml in [payload('28'), payload(count=2), payload().replace('>99<', '>-<')]:
            with self.assertRaises(ValueError):
                parse(xml, ['202402'], 'exports')

    def test_release_dates(self):
        self.assertEqual([expected(dt.date(2026, 1, day)) for day in (1, 11, 21)],
                         ['2025-12-31', '2026-01-10', '2026-01-20'])
