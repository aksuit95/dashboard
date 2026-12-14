"""Publish monthly merchandise trade by HS code from the Customs Service API."""
import datetime as dt
import json
import os
from pathlib import Path
import re
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlencode
from urllib.request import urlopen
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / 'public/data/market-indicators-live/korea-trade-items.json'
CONFIG = ROOT / 'config/korea-trade-items.json'
SOURCE = '관세청 품목별 수출입실적'
API = 'https://apis.data.go.kr/1220000/Itemtrade/getItemtradeList'
HISTORY_MONTHS = 60
REFRESH_MONTHS = 6


def amount(row, field):
    value = (row.findtext(field) or '').strip()
    if value in ('', '-'):
        return None
    if not re.fullmatch(r'[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+', value):
        raise ValueError(f'잘못된 거래금액 필드 {field}')
    result = int(value.replace(',', ''))
    if result > 2**53 - 1:
        raise ValueError(f'거래금액 범위 초과 {field}')
    return result


def sum_amounts(values):
    if any(value is None for value in values):
        return None
    total = sum(values)
    if total > 2**53 - 1:
        raise ValueError('합산한 거래금액 범위 초과')
    return total


def parse_response(payload, code, periods):
    root = ET.fromstring(payload)
    status = root.findtext('./header/resultCode') or root.findtext('.//returnReasonCode')
    if status and status.strip() in ('03', '3'):
        return {}
    if not status or status.strip() not in ('00', '0'):
        safe_code = status if status and re.fullmatch(r'[0-9]{1,3}', status) else '확인 불가'
        raise ValueError(f'관세청 API 오류 코드 {safe_code}')
    body = root.find('body')
    if body is None:
        raise ValueError('관세청 API 자료 본문 누락')
    items = body.findall('./items/item')
    count = body.findtext('totalCount')
    if count is not None and int(count) != len(items):
        raise ValueError('관세청 API 응답 일부 누락')
    by_month = {}
    seen = set()
    summary = None
    modes = set()
    for row in items:
        year = (row.findtext('year') or '').strip()
        actual_code = (row.findtext('hsCode') or '').strip()
        if year == '총계':
            if summary is not None or actual_code not in ('', '-'):
                raise ValueError(f'관세청 API 총계 형식 오류 ({code})')
            summary = (amount(row, 'expDlr'), amount(row, 'impDlr'))
            continue
        month = re.sub(r'[.\-\s]', '', year)
        is_detail = len(actual_code) == 10 and actual_code.isascii() and actual_code.isdigit() and actual_code.startswith(code)
        if month not in periods or not (actual_code == code or is_detail) or (month, actual_code) in seen:
            raise ValueError(f'집계월·HS 코드 불일치 또는 중복 ({code})')
        seen.add((month, actual_code))
        modes.add(actual_code == code)
        by_month.setdefault(month, []).append((amount(row, 'expDlr'), amount(row, 'impDlr')))
    if len(modes) > 1:
        raise ValueError(f'품목 합계와 세부 코드 중복 ({code})')
    if summary is not None:
        for index, expected in enumerate(summary):
            measured = sum_amounts([pair[index] for rows in by_month.values() for pair in rows])
            if expected is not None and measured is not None and expected != measured:
                raise ValueError(f'관세청 API 총계와 세부 금액 합계 불일치 ({code})')
    result = {}
    for month, rows in by_month.items():
        exports = sum_amounts([pair[0] for pair in rows])
        imports = sum_amounts([pair[1] for pair in rows])
        if exports is not None or imports is not None:
            result[month] = dict(month=f'{month[:4]}-{month[4:]}', exports=exports, imports=imports)
    return result


def request_trade(periods, key, code=None, api=API):
    params = dict(serviceKey=unquote(key), strtYymm=periods[0], endYymm=periods[-1])
    if code is not None:
        params['hsSgn'] = code
    query = urlencode(params)
    for attempt in range(3):
        try:
            with urlopen(f'{api}?{query}', timeout=30) as response:
                return response.read()
        except HTTPError as error:
            if attempt == 2 or (error.code < 500 and error.code != 429):
                raise ValueError(f'관세청 API HTTP {error.code}') from None
        except (URLError, TimeoutError):
            if attempt == 2:
                raise ValueError('관세청 API에 연결할 수 없습니다') from None
        time.sleep(3 * (attempt + 1))


def fetch(code, periods, key):
    return parse_response(request_trade(periods, key, code), code, periods)


def past_months(today, count=HISTORY_MONTHS):
    current = today.year * 12 + today.month - 1
    return [f'{number // 12:04}{number % 12 + 1:02}' for number in range(current - count, current)]


def publish_json(target, snapshot):
    with tempfile.NamedTemporaryFile('w', dir=target.parent, encoding='utf-8', delete=False) as stream:
        temp = Path(stream.name)
    try:
        temp.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
        temp.replace(target)
    finally:
        temp.unlink(missing_ok=True)


def collect(today, key):
    periods = past_months(today)
    old = json.loads(DEST.read_text(encoding='utf-8')) if DEST.exists() else {}
    if old and (old.get('source'), old.get('unit')) != (SOURCE, 'USD'):
        raise ValueError('기존 품목별 저장본의 출처 또는 단위 불일치')
    existing = {item['code']: item['points'] for item in old.get('items', [])}
    items = []
    for item in json.loads(CONFIG.read_text(encoding='utf-8')):
        code = item['code']
        previous = {p['month'].replace('-', ''): p for p in existing.get(code, [])}
        cutoff = min(max(previous), periods[-REFRESH_MONTHS:][0]) if previous else periods[0]
        needed = [period for period in periods if period >= cutoff]
        fresh = {}
        # The API accepts a maximum of one year per request.
        for start in range(0, len(needed), 12):
            fresh.update(fetch(code, needed[start:start + 12], key))
        if not fresh and not previous:
            raise ValueError(f'HS {code}의 월별 자료가 없습니다')
        fresh_or_older = previous | fresh
        points = [fresh_or_older[p] for p in periods if p in fresh_or_older]
        if not points:
            raise ValueError(f'HS {code}의 조회 기간 내 자료가 없습니다')
        items.append(dict(code=code, points=points))

    if old.get('items') == items:
        print('품목별 수출입 자료 변경 없음')
        return
    snapshot = dict(source=SOURCE, unit='USD', fetchedAt=dt.datetime.now(dt.timezone.utc).isoformat(), items=items)
    publish_json(DEST, snapshot)
    print(f'관세청 월별 수출입 저장 · {len(items)}개 HS 코드')


if __name__ == '__main__':
    key = os.environ.get('CUSTOMS_TRADE_API_KEY', '').strip()
    if not key:
        raise SystemExit('CUSTOMS_TRADE_API_KEY가 설정되지 않았습니다.')
    try:
        collect(dt.datetime.now(dt.timezone(dt.timedelta(hours=9))).date(), key)
    except (ValueError, ET.ParseError) as error:
        raise SystemExit(str(error)) from None
