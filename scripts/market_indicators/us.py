"""US index closes from Yahoo and official Treasury constant-maturity par yields."""
import datetime as dt
import csv
import io
import json
import math
from pathlib import Path
import re
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from us_market_calendar import eastern_time as eastern, latest_completed_session, read_us_market_calendar

UTC = dt.timezone.utc

def latest_index_session(now, *, cash_close=False):
    """NASDAQ/S&P use the cash close; VIX/SOX use their later publication cutoff."""
    cutoff = None if cash_close else dt.time(17)
    return latest_completed_session(eastern(now), read_us_market_calendar(), fixed_close=cutoff)


def eastern_time(timestamp):
    return eastern(dt.datetime.fromtimestamp(timestamp, UTC))


def collect_index(start, end, symbol, now=None, fetch=None):
    if symbol not in ('^IXIC','^GSPC','^VIX','^SOX'): raise ValueError('미국 지수 심볼 오류')
    now=now or dt.datetime.now(UTC)
    p1=int(dt.datetime.combine(start-dt.timedelta(days=2),dt.time(),UTC).timestamp())
    p2=int(dt.datetime.combine(end+dt.timedelta(days=2),dt.time(),UTC).timestamp())
    url='https://query1.finance.yahoo.com/v8/finance/chart/'+urllib.parse.quote(symbol,safe='')+'?'+urllib.parse.urlencode({'period1':p1,'period2':p2,'interval':'1d'})
    if fetch is None:
        def fetch(u):
            req=urllib.request.Request(u,headers={'User-Agent':'Mozilla/5.0'})
            with urllib.request.urlopen(req,timeout=30) as r: return json.load(r)
    result=fetch(url)['chart']['result'][0]; meta=result['meta']
    timezone = 'America/Chicago' if symbol == '^VIX' else 'America/New_York'
    if meta.get('symbol') != symbol or meta.get('currency') != 'USD' or meta.get('exchangeTimezoneName') != timezone or meta.get('instrumentType') != 'INDEX': raise ValueError('미국 지수 심볼·시간대 오류')
    timestamps=result['timestamp']; closes=result['indicators']['quote'][0]['close']
    if len(timestamps)!=len(closes): raise ValueError('미국 지수 일봉 길이 불일치')
    is_disparity = symbol in ('^IXIC', '^GSPC')
    ny_now = eastern(now)
    expected = min(end, latest_index_session(now, cash_close=is_disparity))
    values = {}
    for stamp,close in zip(timestamps,closes):
        day=eastern_time(stamp).date()
        if not start <= day <= expected or close is None: continue
        if not isinstance(close,(int,float)) or isinstance(close,bool) or not math.isfinite(close) or close<=0 or day.isoformat() in values: raise ValueError('미국 지수 날짜·값 오류')
        values[day.isoformat()]=close
    points=[{'date':d,'value':v} for d,v in sorted(values.items())]
    if not points: raise ValueError('확정된 미국 지수 종가 없음')
    if points[-1]['date'] != expected.isoformat(): raise ValueError(f"미국 지수 종가 지연: {points[-1]['date']} (필요 {expected})")
    if is_disparity and expected == ny_now.date():
        reported_at = meta.get('regularMarketTime')
        reported_close = meta.get('regularMarketPrice')
        if type(reported_at) is not int or not 0 < reported_at <= now.timestamp():
            raise ValueError(f"{expected} 미국 정규장 종가 시각 미확인")
        quote_clock = eastern_time(reported_at)
        calendar = read_us_market_calendar()
        if quote_clock.date() != expected or quote_clock.time() < calendar.regular_close_time(expected):
            raise ValueError(f"{expected} 미국 정규장 종가 시각 미확인")
        if type(reported_close) not in (int, float) or not math.isclose(points[-1]['value'], reported_close, abs_tol=0.005):
            raise ValueError(f"{expected} 미국 일봉과 정규장 종가 불일치")
    return points

def latest_treasury_session(now):
    text = (Path(__file__).resolve().parents[2] / 'config/market-calendar.ts').read_text(encoding='utf-8')
    holidays = set(re.findall(r'"(\d{4}-\d{2}-\d{2})"', text.split('export const US_TREASURY_HOLIDAYS', 1)[1].split(';', 1)[0]))
    years = {int(date[:4]) for date in holidays}
    clock = eastern(now)
    day = clock.date() - dt.timedelta(days=clock.hour < 17)
    for _ in range(15):
        if day.year not in years: raise ValueError('미국 국채 공표 캘린더 업데이트 필요')
        if day.weekday() < 5 and day.isoformat() not in holidays: return day
        day -= dt.timedelta(days=1)
    raise ValueError('최근 미국 국채 금리 공표일 확인 실패')


NS={'m':'http://schemas.microsoft.com/ado/2007/08/dataservices/metadata','d':'http://schemas.microsoft.com/ado/2007/08/dataservices'}
def collect_treasury(start, end, maturity, fetch=None):
    fields={'10':'BC_10YEAR','2':'BC_2YEAR'}
    if maturity not in fields: raise ValueError('국채 만기 오류')
    if fetch is None:
        def fetch(u):
            req=urllib.request.Request(u,headers={'User-Agent':'Mozilla/5.0'})
            with urllib.request.urlopen(req,timeout=30) as r: return r.read()
    values={}
    for year in range(start.year,end.year+1):
        url='https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?'+urllib.parse.urlencode({'data':'daily_treasury_yield_curve','field_tdr_date_value':year})
        yearly={}
        def add(raw_date, raw_value):
            if raw_value is None or not str(raw_value).strip() or str(raw_value).strip() == 'N/A': return
            day=dt.date.fromisoformat(raw_date); value=float(raw_value)
            if day.year != year: raise ValueError('미 국채금리 연도 오류')
            if not start <= day <= end: return
            if not math.isfinite(value) or value < 0 or value > 100 or day.isoformat() in yearly: raise ValueError('미 국채금리 값·날짜 오류')
            yearly[day.isoformat()]=value
        try:
            rows=ET.fromstring(fetch(url)).findall('.//m:properties',NS)
            if not rows: raise ValueError(f'미 재무부 {year} 금리 이력 없음')
            for row in rows:
                raw_date=row.findtext('d:NEW_DATE',namespaces=NS)
                if raw_date: add(raw_date[:10], row.findtext('d:'+fields[maturity],namespaces=NS))
            if year == end.year and (not yearly or max(yearly) != end.isoformat()):
                raise ValueError('XML 최신 공표일 누락')
        except (OSError, ValueError, ET.ParseError):
            # The official CSV is a separate publication path; XML can return
            # HTTP 404 or a successful but stale annual response.
            yearly={}
            url=f'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{year}/all?'+urllib.parse.urlencode({'type':'daily_treasury_yield_curve','field_tdr_date_value':year,'_format':'csv'})
            raw=fetch(url)
            text=raw.decode('utf-8-sig') if isinstance(raw,bytes) else raw.lstrip('\ufeff')
            reader=csv.DictReader(io.StringIO(text))
            field=f'{maturity} Yr'
            if not reader.fieldnames or 'Date' not in reader.fieldnames or field not in reader.fieldnames: raise ValueError('미 재무부 CSV 열 오류')
            for row in reader:
                day=dt.datetime.strptime(row['Date'],'%m/%d/%Y').date()
                add(day.isoformat(), row[field])
            if year == end.year and (not yearly or max(yearly) != end.isoformat()): raise ValueError('CSV 최신 공표일 누락')
        values.update(yearly)
    points=[{'date':d,'value':v} for d,v in sorted(values.items())]
    if not points: raise ValueError('미 국채금리 이력 없음')
    return points
