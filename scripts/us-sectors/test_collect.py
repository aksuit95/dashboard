import importlib.util
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('collector', 'scripts/us-sectors/collect.py')
collector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collector)

class CollectorTest(unittest.TestCase):
    def test_classification_uses_actual_industry(self):
        self.assertEqual(collector.classify('Semiconductor Equipment', 'Information Technology', 'AMAT'), '반도체 장비')
        self.assertEqual(collector.classify('Semiconductors', 'Technology', 'NVDA'), '반도체')
        self.assertEqual(collector.classify('Industrial Machinery', 'Technology', 'ASML'), '반도체 장비')
        self.assertEqual(collector.classify('Biotechnology', 'Health Care', 'AMGN'), '제약·바이오')
    def test_expected_session_uses_us_holidays_and_close(self):
        calendar = collector.read_us_market_calendar()
        cases = {
            '2026-11-12T21:00:00': '2026-11-12',
            '2026-11-12T20:59:59': '2026-11-11',
            '2026-11-26T21:10:00': '2026-11-25',
            '2026-11-27T17:59:59': '2026-11-25',
            '2026-11-27T18:00:00': '2026-11-27',
            '2026-11-29T21:10:00': '2026-11-27',
            '2027-01-01T22:00:00': '2026-12-31',
            '2027-01-04T20:59:59': '2026-12-31',
            '2027-01-04T21:00:00': '2027-01-04',
            '2027-11-26T18:00:00': '2027-11-26',
        }
        for utc_time, expected in cases.items():
            with self.subTest(utc_time=utc_time):
                clock = collector.eastern(datetime.fromisoformat(utc_time).replace(tzinfo=timezone.utc))
                self.assertEqual(collector.latest_completed_session(clock, calendar).isoformat(), expected)
        with self.assertRaises(ValueError):
            collector.latest_completed_session(collector.eastern(datetime(2028, 1, 4, 22, tzinfo=timezone.utc)), calendar)

    def test_us_daylight_transition(self):
        self.assertEqual(collector.eastern(datetime(2026,3,8,6,59,tzinfo=timezone.utc)).utcoffset().total_seconds(), -18000)
        self.assertEqual(collector.eastern(datetime(2026,3,8,7,0,tzinfo=timezone.utc)).utcoffset().total_seconds(), -14400)
        self.assertEqual(collector.eastern(datetime(2026,11,1,6,0,tzinfo=timezone.utc)).utcoffset().total_seconds(), -18000)

    def test_regular_quote_fills_a_missing_bar_only_after_the_right_session_closes(self):
        quote = {"meta": {"regularMarketPrice": 25.31, "postMarketPrice": 27}}
        quote["meta"]["regularMarketTime"] = datetime(2026, 11, 19, 20, 59, tzinfo=timezone.utc).timestamp()
        self.assertIsNone(collector.latest_regular_close(quote, "2026-11-19", 16))
        quote["meta"]["regularMarketTime"] = datetime(2026, 11, 19, 21, tzinfo=timezone.utc).timestamp()
        self.assertEqual(collector.latest_regular_close(quote, "2026-11-19", 16), 25.31)
        self.assertIsNone(collector.latest_regular_close(quote, "2026-11-20", 16))

    def test_market_cap_uses_shares_on_or_before_the_requested_date(self):
        shares = [("2026-11-01", 100), ("2026-11-15", 200)]
        splits = [("2026-11-12", 2)]
        self.assertIsNone(collector.estimate_market_cap("2026-10-31", 40, shares, splits))
        self.assertEqual(collector.estimate_market_cap("2026-11-10", 40, shares, splits), 8000)
        self.assertEqual(collector.estimate_market_cap("2026-11-19", 41, shares, splits), 8200)

    def test_index_returns_use_the_selected_sessions_exact_comparison_dates(self):
        sessions = [str(i) for i in range(285)]
        closes = {day: 1000 + i for i, day in enumerate(sessions)}
        selected = sessions[275]
        del closes[sessions[275 - 21]]
        returns = collector.index_period_returns(sessions, closes, [selected])[selected]
        self.assertEqual(returns['1w']['previousDate'], sessions[270])
        self.assertAlmostEqual(returns['1w']['change'], (1275 / 1270 - 1) * 100)
        self.assertEqual(returns['1y']['previousDate'], sessions[23])
        self.assertAlmostEqual(returns['1y']['change'], (1275 / 1023 - 1) * 100)
        self.assertNotIn('1m', returns)

    def test_index_ytd_requires_the_previous_year_final_session(self):
        sessions = ['2025-12-30', '2025-12-31', '2026-01-02']
        closes = dict(zip(sessions, [90, 100, 110]))
        selected = sessions[-1]
        result = collector.index_period_returns(sessions, closes, [selected])[selected]
        self.assertEqual(result['ytd']['previousDate'], '2025-12-31')
        self.assertAlmostEqual(result['ytd']['change'], 10)
        del closes['2025-12-31']
        result = collector.index_period_returns(sessions, closes, [selected])[selected]
        self.assertNotIn('ytd', result)

if __name__ == '__main__': unittest.main()
