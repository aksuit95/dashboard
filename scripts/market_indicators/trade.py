"""Publish all-goods monthly trade from unfiltered Customs Service API totals."""
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import json
import os
import re
from xml.etree import ElementTree as ET

from trade_items import ROOT, amount, past_months, publish_json, request_trade, sum_amounts

DEST = ROOT / 'public/data/market-indicators-live/korea-trade.json'
SOURCE = '관세청 품목별 수출입실적 · 전체 총계'
PREVIOUS_SOURCE = '관세청 · 한국은행 ECOS 901Y118'
REFRESH_MONTHS = 6


def parse_total(payload, period):
    root = ET.fromstring(payload)
    status = (root.findtext('./header/resultCode') or root.findtext('.//returnReasonCode') or '').strip()
    if status in ('03', '3'):
        return None
    if status not in ('00', '0'):
        safe_code = status if re.fullmatch(r'[0-9]{1,3}', status) else '확인 불가'
        raise ValueError(f'관세청 API 오류 코드 {safe_code}')
    body = root.find('body')
    if body is None:
        raise ValueError('관세청 전체 상품 자료 본문 누락')
    items = body.findall('./items/item')
    if not items:
        return None

    detail = {}
    summary = None
    for row in items:
        year = (row.findtext('year') or '').strip()
        code = (row.findtext('hsCode') or '').strip()
        pair = (amount(row, 'expDlr'), amount(row, 'impDlr'))
        if year == '총계':
            if summary is not None or code != '-':
                raise ValueError(f'전체 총계 행이 중복되거나 형식이 일치하지 않습니다 ({period})')
            summary = pair
            continue

        # Some historical rows carry shorter codes. Keep the source identifier for deduplication.
        if re.sub(r'[.\-\s]', '', year) != period or not re.fullmatch(r'[0-9]{1,10}', code) or code in detail:
            raise ValueError(f'집계월 또는 세부 HS 코드 검증 실패 ({period})')
        detail[code] = pair

    if not detail and summary in (None, (0, 0), (None, None)):
        return None
    if not detail or summary is None or any(value is None or value <= 0 for value in summary):
        raise ValueError(f'전체 수출입 총계가 누락됐습니다 ({period})')
    measured = tuple(sum_amounts([pair[flow] for pair in detail.values()]) for flow in (0, 1))
    if measured != summary:
        raise ValueError(f'전체 총계와 세부 품목 합계가 일치하지 않습니다 ({period})')
    return dict(month=f'{period[:4]}-{period[4:]}', exports=summary[0], imports=summary[1])


def fetch(period, key):
    # Omit the HS filter and request exactly one month. The total row covers the request period.
    return parse_total(request_trade([period], key), period)


def collect(today, key):
    periods = past_months(today, count=64)
    old = json.loads(DEST.read_text(encoding='utf-8')) if DEST.exists() else {}
    if old and (old.get('source') not in (SOURCE, PREVIOUS_SOURCE) or old.get('unit') != 'USD'):
        raise ValueError('기존 수출입 총계의 출처 또는 단위가 일치하지 않습니다')
    old_points = old.get('points', [])
    # The entire time series is fetched again when migrating from ECOS.
    cached = {p['month'].replace('-', ''): p for p in old_points[:-REFRESH_MONTHS]} if old.get('source') == SOURCE else {}
    needed = [period for period in periods if period not in cached]
    with ThreadPoolExecutor(max_workers=3) as executor:
        for period, point in zip(needed, executor.map(lambda month: fetch(month, key), needed)):
            if point is not None:
                cached[period] = point
    points = [cached[period] for period in periods if period in cached]
    if (len(points) < 60 or any(period not in cached for period in periods[:len(points)])
            or (old_points and points[-1]['month'] < old_points[-1]['month'])):
        raise ValueError('월별 전체 수출입 이력이 연속적이지 않거나 최신 관측월이 누락됐습니다')
    print(f"관세청 전체 수출입 {len(points)}개월 · 최신 {points[-1]['month']}")
    if old.get('source') != SOURCE or old_points != points:
        snapshot = dict(source=SOURCE, unit='USD', fetchedAt=dt.datetime.now(dt.timezone.utc).isoformat(), points=points)
        publish_json(DEST, snapshot)


if __name__ == '__main__':
    key = os.environ.get('CUSTOMS_TRADE_API_KEY', '').strip()
    if not key:
        raise SystemExit('CUSTOMS_TRADE_API_KEY가 설정되지 않았습니다.')
    try:
        collect(dt.datetime.now(dt.timezone(dt.timedelta(hours=9))).date(), key)
    except (ValueError, ET.ParseError) as error:
        raise SystemExit(str(error)) from None
