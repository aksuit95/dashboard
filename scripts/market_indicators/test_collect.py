import datetime as dt
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import adr
import fx
import krx
import session
import collect
import us

class TestMarketIndicators(unittest.TestCase):
    def test_session_respects_cutoff_weekend_and_holiday(self):
        utc=dt.timezone.utc
        self.assertEqual(session.latest_session(dt.datetime(2026,11,9,6,59,tzinfo=utc)).isoformat(),'2026-11-06')
        self.assertEqual(session.latest_session(dt.datetime(2026,11,9,7,0,tzinfo=utc)).isoformat(),'2026-11-09')
        self.assertEqual(session.latest_session(dt.datetime(2026,10,5,8,0,tzinfo=utc)).isoformat(),'2026-10-02')
        self.assertEqual(session.latest_session(dt.datetime(2026,11,19,7,29,tzinfo=utc)).isoformat(),'2026-11-18')
        self.assertEqual(session.latest_session(dt.datetime(2026,11,19,7,30,tzinfo=utc)).isoformat(),'2026-11-19')
    def test_krx_calendar_crosses_reviewed_years(self):
        utc = dt.timezone.utc
        self.assertEqual(session.latest_session(dt.datetime(2027, 1, 1, 7, tzinfo=utc)).isoformat(), '2026-12-30')
        self.assertEqual(session.latest_session(dt.datetime(2027, 1, 4, 6, 59, tzinfo=utc)).isoformat(), '2026-12-30')
        with self.assertRaisesRegex(ValueError, '특별 운영시간'):
            session.latest_session(dt.datetime(2027, 1, 4, 7, tzinfo=utc))
        self.assertEqual(session.latest_session(dt.datetime(2027, 1, 5, 7, tzinfo=utc)).isoformat(), '2027-01-05')
        self.assertEqual(session.latest_session(dt.datetime(2027, 2, 9, 7, tzinfo=utc)).isoformat(), '2027-02-05')

    def test_krx_parses_only_explicit_web_close_and_checks_latest(self):
        start=dt.date(2026,1,1); end=dt.date(2026,1,25)
        rows=[{'TRD_DD':(start+dt.timedelta(days=i)).strftime('%Y/%m/%d'),'CLSPRC_IDX':str(1000+i)} for i in range(25)]
        def request(url, body):
            self.assertEqual(body['indIdx2'],'001')
            return json.dumps({'output':rows})
        data=krx.collect(start,end,'KOSPI',Path('.'),request)
        self.assertEqual(data[-1],{'date':'2026-01-25','value':1024.0})
        with self.assertRaises(ValueError): krx.collect(start,end,'KOSPI',Path('.'),lambda u,b:json.dumps({'output':rows[:-1]}))
    def test_fx_excludes_current_london_session_and_validates_currency(self):
        start=dt.date(2026,11,5); end=dt.date(2026,11,9); now=dt.datetime(2026,11,9,8,tzinfo=dt.timezone.utc)
        ts=lambda d:int(dt.datetime.fromisoformat(d).replace(tzinfo=dt.timezone.utc).timestamp())
        result={'chart':{'result':[{'meta':{'symbol':'KRW=X','currency':'KRW','exchangeTimezoneName':'Europe/London'},'timestamp':[ts('2026-11-06'),ts('2026-11-09')],'indicators':{'quote':[{'close':[1400,1401]}]}}]}}
        points=fx.collect(start,end,now,lambda _:result)
        self.assertEqual(points,[{'date':'2026-11-06','value':1400}])
        result['chart']['result'][0]['meta']['currency']='USD'
        with self.assertRaises(ValueError): fx.collect(start,end,now,lambda _:result)
    def test_adr_reuses_existing_publication_only_at_matching_date(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp); (root/'data/adr').mkdir(parents=True)
            obj={'version':1,'source':'NAVER_KRX_REGULAR','asOf':'2026-11-06','fetchedAt':'2026-11-06T07:00:00Z','markets':{'KOSPI':{'days':[{'date':'2026-11-06','value':80}]}}}
            (root/'data/adr/board.json').write_text(json.dumps(obj),encoding='utf-8')
            self.assertEqual(adr.collect(dt.date(2026,1,1),dt.date(2026,11,6),'KOSPI',root)[0][0]['value'],80)
            with self.assertRaises(ValueError): adr.collect(dt.date(2026,1,1),dt.date(2026,11,9),'KOSPI',root)
    def test_failed_source_keeps_previous_data(self):
        with tempfile.TemporaryDirectory() as temp:
            target=Path(temp)
            with patch.object(collect,'DEST',target), patch.object(collect.krx,'collect',side_effect=ValueError('network')), patch.object(collect.adr,'collect',side_effect=ValueError('missing')), patch.object(collect.fx,'collect',side_effect=ValueError('network')):
                (target/'kospi.json').write_text('[{"date":"2026-11-05","value":100}]',encoding='utf-8')
                (target/'kospi.meta.json').write_text('{"asOf":"2026-11-05","fetchedAt":"2026-11-05T08:00:00Z"}',encoding='utf-8')
                failures=collect.run(now=dt.datetime(2026,11,9,0,0,tzinfo=dt.timezone.utc), only={'kospi','kosdaq','adr_kospi','adr_kosdaq','usdkrw'})
                self.assertEqual(len(failures),5)
                self.assertEqual(json.loads((target/'kospi.json').read_text())[0]['value'],100)
                meta=json.loads((target/'kospi.meta.json').read_text(encoding='utf-8'))
                self.assertEqual(meta['status'],'error'); self.assertEqual(meta['asOf'],'2026-11-05')
    def test_index_collection_only_appends_to_existing_krx_history(self):
        original = [{'date':'2026-11-06','value':100}]
        last, later = original[-1], {'date':'2026-11-09','value':101}
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp)
            (target/'kospi.json').write_text(json.dumps(original),encoding='utf-8')
            (target/'kospi.meta.json').write_text(json.dumps({'status':'ok','source':'KRX 정보데이터시스템','basis':'KRX 정규장 15:30 KST','asOf':'2026-11-06'}),encoding='utf-8')
            with patch.object(collect,'DEST',target), patch.object(collect.krx,'collect',return_value=[last,later]) as source, patch.object(collect,'atomic') as write:
                self.assertEqual(collect.run(now=dt.datetime(2026,11,9,8,tzinfo=dt.timezone.utc),only={'kospi'}),[])
                self.assertEqual(source.call_args.args[0],dt.date.fromisoformat(last['date']))
                self.assertEqual(write.call_args_list[0].args[1], original+[later])

    def test_us_only_does_not_depend_on_krx_calendar_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp)
            now = dt.datetime(2026,11,9,0,0,tzinfo=dt.timezone.utc)
            points = [{'date':'2026-11-06','value':25000}]
            (target/'nasdaq.json').write_text(json.dumps(points),encoding='utf-8')
            (target/'nasdaq.meta.json').write_text(json.dumps({'status':'ok','source':'Yahoo Finance ^IXIC','basis':'미국 정규장 종가 · 뉴욕 거래일 (ET)','asOf':'2026-11-06'}),encoding='utf-8')
            with patch.object(collect,'DEST',target), patch.object(session,'latest_session',side_effect=ValueError('KRX calendar')), patch.object(us,'collect_index',return_value=points):
                self.assertEqual(collect.run(now=now,only={'nasdaq'}),[])
                before = (target/'nasdaq.meta.json').read_bytes()
                self.assertEqual(collect.run(now=now+dt.timedelta(hours=1),only={'nasdaq'}),[])
                self.assertEqual((target/'nasdaq.meta.json').read_bytes(),before)
                self.assertFalse((target/'kospi.json').exists())
    def test_us_index_excludes_intraday_and_uses_new_york_dates(self):
        utc=dt.timezone.utc
        ts=lambda s:int(dt.datetime.fromisoformat(s).replace(tzinfo=utc).timestamp())
        sample={'chart':{'result':[{'meta':{'symbol':'^IXIC','currency':'USD','exchangeTimezoneName':'America/New_York','instrumentType':'INDEX','regularMarketTime':ts('2026-11-09T21:01:00'),'regularMarketPrice':26000},'timestamp':[ts('2026-11-06T14:30:00'),ts('2026-11-09T14:30:00')],'indicators':{'quote':[{'close':[25000,26000]}]}}]}}
        start,end=dt.date(2026,11,1),dt.date(2026,11,9)
        data=us.collect_index(start,end,'^IXIC',dt.datetime(2026,11,9,19,tzinfo=utc),lambda _:sample)
        self.assertEqual(data,[{'date':'2026-11-06','value':25000}])
        now=dt.datetime(2026,11,9,21,5,tzinfo=utc)
        data=us.collect_index(start,end,'^IXIC',now,lambda _:sample)
        self.assertEqual(data[-1]['date'],'2026-11-09')
        meta=sample['chart']['result'][0]['meta']
        meta['regularMarketPrice']=25000
        with self.assertRaisesRegex(ValueError,'일봉과 정규장 종가 불일치'):
            us.collect_index(start,end,'^IXIC',now,lambda _:sample)
        meta['regularMarketPrice']=26000
        meta['regularMarketTime']=ts('2026-11-09T20:59:59')
        with self.assertRaisesRegex(ValueError,'종가 시각 미확인'):
            us.collect_index(start,end,'^IXIC',now,lambda _:sample)
        self.assertEqual(us.eastern_time(ts('2026-03-08T06:59:00')).hour,1)
        self.assertEqual(us.eastern_time(ts('2026-03-08T07:00:00')).hour,3)
    def test_disparity_close_respects_dst_early_close_and_holidays(self):
        for moment,expected in [
            ('2026-10-29T19:59:59','2026-10-28'),
            ('2026-10-29T20:00:00','2026-10-29'),
            ('2026-11-27T17:59:59','2026-11-25'),
            ('2026-11-27T18:00:00','2026-11-27'),
            ('2027-01-01T21:05:00','2026-12-31'),
            ('2027-11-26T18:05:00','2027-11-26'),
        ]:
            now=dt.datetime.fromisoformat(moment).replace(tzinfo=dt.timezone.utc)
            self.assertEqual(us.latest_index_session(now,cash_close=True).isoformat(),expected)

    def test_four_indexes_wait_until_eight_kst_in_winter_and_summer(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp)
            saved = {'asOf': '2026-12-01', 'status': 'ok'}
            for name in collect.US_INDEXES:
                (target/f'{name}.meta.json').write_text(json.dumps(saved),encoding='utf-8')
            before = {f.name: f.read_bytes() for f in target.iterdir()}
            with patch.object(collect, 'DEST', target), patch.object(us, 'collect_index') as fetch, patch.object(collect, 'atomic') as write:
                for moment in ('2026-12-02T21:17:42+00:00', '2026-12-02T22:22:35+00:00',
                               '2026-12-02T22:59:59+00:00', '2026-07-08T22:59:59+00:00'):
                    with self.subTest(moment=moment):
                        self.assertEqual(collect.run(now=dt.datetime.fromisoformat(moment), only=collect.US_INDEXES), [])
                fetch.assert_not_called()
                write.assert_not_called()
                self.assertEqual({f.name: f.read_bytes() for f in target.iterdir()}, before)

    def test_all_six_risk_series_start_at_eight_kst(self):
        with tempfile.TemporaryDirectory() as temp:
            target=Path(temp)
            old=[{'date':'2026-12-04','value':100}]
            for name,symbol in [('nasdaq','^IXIC'),('sp500','^GSPC')]:
                (target/f'{name}.json').write_text(json.dumps(old),encoding='utf-8')
                (target/f'{name}.meta.json').write_text(json.dumps({'status':'ok','source':f'Yahoo Finance {symbol}','basis':'미국 정규장 종가 · 뉴욕 거래일 (ET)','asOf':'2026-12-04'}),encoding='utf-8')
            with patch.object(collect,'DEST',target), patch.object(us,'collect_index',return_value=old+[{'date':'2026-12-07','value':101}]) as indexes, patch.object(us,'collect_treasury',return_value=[{'date':'2026-12-07','value':4.5}]) as rates:
                self.assertEqual(collect.run(now=dt.datetime(2026,12,7,23,tzinfo=dt.timezone.utc),only=collect.US_INDEXES|collect.US_TREASURY),[])
                self.assertEqual(indexes.call_count,4)
                self.assertEqual(rates.call_count,2)

    def test_hourly_retries_fetch_only_unpublished_index_closes(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp)
            symbols = {'nasdaq':'^IXIC','sp500':'^GSPC','vix':'^VIX','sox':'^SOX'}
            previous = [{'date':'2026-11-27','value':100}]
            for name, symbol in symbols.items():
                (target/f'{name}.json').write_text(json.dumps(previous),encoding='utf-8')
                (target/f'{name}.meta.json').write_text(json.dumps({
                    'status':'ok','source':f'Yahoo Finance {symbol}',
                    'basis':'미국 정규장 종가 · 뉴욕 거래일 (ET)','asOf':'2026-11-27',
                }),encoding='utf-8')

            def provider(_start, _end, symbol, now):
                if (symbol == '^VIX' and now.hour < 2) or (symbol == '^SOX' and now.hour == 0):
                    raise ValueError('delayed close')
                return previous + [{'date':'2026-11-30','value':110}]

            with patch.object(collect,'DEST',target), patch.object(us,'collect_index',side_effect=provider) as fetch:
                for hour, failures, calls in [
                    (0, ['vix','sox'], ['^IXIC','^GSPC','^VIX','^SOX']),
                    (1, ['vix'], ['^VIX','^SOX']),
                    (2, [], ['^VIX']),
                    (3, [], []),
                ]:
                    fetch.reset_mock()
                    now = dt.datetime(2026,12,1,hour,tzinfo=dt.timezone.utc)
                    self.assertEqual(collect.run(now=now,only=set(symbols)), failures)
                    self.assertEqual([call.args[2] for call in fetch.call_args_list], calls)
                    for name in symbols:
                        meta = json.loads((target/f'{name}.meta.json').read_text(encoding='utf-8'))
                        self.assertEqual(meta['asOf'], '2026-11-27' if name in failures else '2026-11-30')
                        self.assertEqual(meta['status'], 'error' if name in failures else 'ok')

    def test_treasury_waits_until_eight_kst(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp)
            with patch.object(collect, 'DEST', target), patch.object(us, 'collect_treasury') as fetch:
                for hour, minute in ((20, 0), (21, 0), (22, 59)):
                    now = dt.datetime(2026, 12, 3, hour, minute, tzinfo=dt.timezone.utc)
                    self.assertEqual(collect.run(now=now, only=collect.US_TREASURY), [])
                fetch.assert_not_called()
                self.assertEqual(list(target.iterdir()), [])

    def test_treasury_waits_for_new_rows_and_skips_published_maturities(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp)
            previous = [{'date':'2026-11-27','value':4.5}]
            for name, years in [('us2y','2'), ('us10y','10')]:
                (target/f'{name}.json').write_text(json.dumps(previous),encoding='utf-8')
                (target/f'{name}.meta.json').write_text(json.dumps({
                    'status':'ok','source':'미국 재무부',
                    'basis':f'{years}년 만기 국채 파 수익률(%) · 뉴욕 약 15:30 호가 기준','asOf':'2026-11-27',
                }),encoding='utf-8')
            now = dt.datetime(2026,12,1,2,tzinfo=dt.timezone.utc)
            latest = {'date':'2026-11-30','value':4.74}
            with patch.object(collect,'DEST',target), patch.object(us,'collect_treasury') as fetch:
                fetch.side_effect = lambda _, __, maturity: previous + ([latest] if maturity == '2' else [])
                self.assertEqual(collect.run(now=now,only={'us2y','us10y'}), ['us10y'])
                self.assertEqual(json.loads((target/'us10y.json').read_text(encoding='utf-8')), previous)
                fetch.reset_mock()
                fetch.side_effect = None
                fetch.return_value = previous
                self.assertEqual(collect.run(now=now+dt.timedelta(hours=1),only={'us2y','us10y'}), ['us10y'])
                fetch.assert_called_once_with(dt.date(2026,11,27),dt.date(2026,11,30),'10')
                fetch.reset_mock()
                fetch.return_value = previous + [latest]
                self.assertEqual(collect.run(now=now+dt.timedelta(hours=2),only={'us2y','us10y'}), [])
                fetch.assert_called_once_with(dt.date(2026,11,27),dt.date(2026,11,30),'10')

    def test_treasury_calendar_uses_federal_holidays(self):
        self.assertEqual(us.latest_treasury_session(dt.datetime(2026,11,12,0,tzinfo=dt.timezone.utc)), dt.date(2026,11,10))
        self.assertEqual(us.latest_treasury_session(dt.datetime(2026,4,4,0,tzinfo=dt.timezone.utc)), dt.date(2026,4,3))

    def test_treasury_falls_back_to_official_csv_after_stale_xml_or_http_error(self):
        import urllib.error
        xml=b'''<feed xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices"><m:properties><d:NEW_DATE>2026-12-03T00:00:00</d:NEW_DATE><d:BC_10YEAR>4.5</d:BC_10YEAR></m:properties></feed>'''
        csv=b'Date,2 Yr,10 Yr\n12/07/2026,4.1,4.6\n12/03/2026,4.0,4.5\n'
        for mode in ('stale','404'):
            calls=[]
            def fetch(url):
                calls.append(url)
                if '/pages/xml?' in url:
                    if mode == '404': raise urllib.error.HTTPError(url,404,'Not Found',{},None)
                    return xml
                self.assertIn('home.treasury.gov/',url)
                self.assertIn('daily-treasury-rates.csv/2026/all?',url)
                return csv
            points=us.collect_treasury(dt.date(2026,12,3),dt.date(2026,12,7),'10',fetch)
            self.assertEqual(points[-1],{'date':'2026-12-07','value':4.6})
            self.assertEqual(len(calls),2)

    def test_treasury_rejects_stale_or_invalid_csv_instead_of_marking_it_current(self):
        for csv in (b'Date,2 Yr,10 Yr\n12/03/2026,4.1,4.6\n',b'Date,2 Yr,10 Yr\n12/07/2026,4.1,nan\n',b'Date,2 Yr,30 Yr\n12/07/2026,4.1,4.6\n'):
            with self.assertRaises(ValueError):
                us.collect_treasury(dt.date(2026,12,3),dt.date(2026,12,7),'10',lambda url: b'<feed/>' if '/pages/xml?' in url else csv)

    def test_treasury_reads_rate_not_price(self):
        xml=b'''<feed xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices"><m:properties><d:NEW_DATE>2026-11-06T00:00:00</d:NEW_DATE><d:BC_10YEAR>4.86</d:BC_10YEAR><d:BC_2YEAR>4.51</d:BC_2YEAR></m:properties></feed>'''
        data=us.collect_treasury(dt.date(2026,1,1),dt.date(2026,11,6),'10',lambda _:xml)
        self.assertEqual(data,[{'date':'2026-11-06','value':4.86}])

    def test_vix_accepts_chicago_timezone_and_rejects_stale_or_wrong_symbol(self):
        utc=dt.timezone.utc
        start,end=dt.date(2026,11,18),dt.date(2026,11,23)
        now=dt.datetime(2026,11,23,0,0,tzinfo=utc)
        result={'meta':{'symbol':'^VIX','currency':'USD','exchangeTimezoneName':'America/Chicago','instrumentType':'INDEX'},
            'timestamp':[int(dt.datetime(2026,11,20,8,tzinfo=utc).timestamp())], 'indicators':{'quote':[{'close':[35.89]}]}}
        fetch=lambda _: {'chart':{'result':[result]}}
        self.assertEqual(us.collect_index(start,end,'^VIX',now,fetch),[{'date':'2026-11-20','value':35.89}])
        result['timestamp']=[int(dt.datetime(2026,11,18,8,tzinfo=utc).timestamp())]
        with self.assertRaisesRegex(ValueError,'종가 지연'): us.collect_index(start,end,'^VIX',now,fetch)
        result['meta']['symbol']='^SOX'
        with self.assertRaisesRegex(ValueError,'심볼'): us.collect_index(start,end,'^VIX',now,fetch)

    def test_us_expected_session_respects_weekends_holidays_and_publication_cutoff(self):
        for moment,expected in [('2026-11-23T00:00:00','2026-11-20'),('2026-11-23T21:59:59','2026-11-20'),
            ('2026-11-23T22:00:00','2026-11-23'),('2026-11-27T00:00:00','2026-11-25')]:
            self.assertEqual(us.latest_index_session(dt.datetime.fromisoformat(moment).replace(tzinfo=dt.timezone.utc)).isoformat(),expected)

    def test_new_risk_series_bootstrap_and_keep_last_success_when_next_collection_fails(self):
        with tempfile.TemporaryDirectory() as temp:
            target=Path(temp)
            points=[{'date':'2026-11-20','value':35.89}]
            with patch.object(collect,'DEST',target), patch.object(us,'collect_index',return_value=points), patch.object(session,'latest_session',side_effect=ValueError('KRX should not be called')):
                self.assertEqual(collect.run(now=dt.datetime(2026,11,23,0,tzinfo=dt.timezone.utc),only={'vix','sox'}),[])
                self.assertEqual(json.loads((target/'vix.meta.json').read_text(encoding='utf-8'))['asOf'],'2026-11-20')
                before=(target/'vix.json').read_bytes()
            with patch.object(collect,'DEST',target), patch.object(us,'collect_index',side_effect=ValueError('delayed')):
                self.assertEqual(set(collect.run(now=dt.datetime(2026,11,24,0,tzinfo=dt.timezone.utc),only={'vix','sox'})),{'vix','sox'})
                self.assertEqual((target/'vix.json').read_bytes(),before)
                meta=json.loads((target/'vix.meta.json').read_text(encoding='utf-8'))
                self.assertEqual(meta['status'],'error')
                self.assertEqual(meta['asOf'],'2026-11-20')
if __name__=='__main__': unittest.main()
