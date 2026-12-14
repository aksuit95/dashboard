"""KCS cumulative preliminary releases. Each position follows the respective Swagger schema."""
import calendar
import datetime as dt
import json
import os
from xml.etree import ElementTree as ET

from trade_items import ROOT, amount, past_months, publish_json, request_trade

DEST = ROOT / 'public/data/market-indicators-live/korea-trade-preliminary.json'
LABELS = {
    'exports': '전체상품 반도체 철강제품 승용차 석유제품 무선통신기기 선박 자동차부품 컴퓨터주변기기 정밀기기 가전제품'.split(),
    'imports': '전체상품 반도체 원유 기계류 가스 반도체제조용장비 정밀기기 석유제품 무선통신기기 승용차 석탄'.split(),
}
KST = dt.timezone(dt.timedelta(hours=9))


def parse(payload, periods, flow):
    root = ET.fromstring(payload)
    status = root.findtext('header/resultCode')
    if status in ('03', '3'):
        return {}
    rows = root.findall('body/items/item')
    if status not in ('00', '0') or root.findtext('body/totalCount') != str(len(rows)):
        raise ValueError('잠정치 응답 오류 또는 행 누락')
    result = {}
    for row in rows:
        month = row.findtext('priodMon', '').strip()
        if month not in periods or row.findtext('priodYear', '').strip() != month[:4]:
            raise ValueError('잠정치 집계월 오류')
        end = calendar.monthrange(int(month[:4]), int(month[4:]))[1]
        date = row.findtext('priodDt', '').strip()
        if date not in ('01~10', '01~20', f'01~{end}'):
            raise ValueError(f'잠정치 누계기간 오류 {month} {date}')
        key = f'{month[:4]}-{month[4:]}-{date[-2:]}'
        values = {}
        for i, label in enumerate(LABELS[flow]):
            value = amount(row, f'itemUsdAmt{i:02}')
            if value is None or value * 1000 > 2**53 - 1:
                raise ValueError(f'{key} {label} 금액 오류')
            values[label] = value * 1000
        if key in result or not values['전체상품'] or max(values.values()) > values['전체상품']:
            raise ValueError(f'{key} 중복 또는 총액 오류')
        result[key] = values
    return result


def expected(today):
    if today.day < 11:
        return (today.replace(day=1) - dt.timedelta(days=1)).isoformat()
    return today.replace(day=10 if today.day < 21 else 20).isoformat()


def collect(today, key):
    periods = past_months(today, 60) + [today.strftime('%Y%m')]
    data = json.loads(DEST.read_text(encoding='utf8')) if DEST.exists() else {'unit': 'USD'}
    if data.get('unit') != 'USD':
        raise ValueError('잠정치 단위 오류')
    failed = []
    for flow, code in [('exports', 'Exp'), ('imports', 'Imp')]:
        api = f'https://apis.data.go.kr/1220000/prlstMmUtPrvi{code}Acrs/getPrlstMmUtPrvi{code}Acrs'
        old = data.get(flow, {}).get('rows', {})
        needed = periods[-3:] if old else periods
        try:
            rows = {k: v for k, v in old.items() if k[:7].replace('-', '') in periods}
            for start in range(0, len(needed), 12):
                batch = needed[start:start+12]
                rows.update(parse(request_trade(batch, key, api=api), batch, flow))
            if not rows or max(rows) > expected(today):
                raise ValueError('잠정치 집계일 확인 필요')
            if old != rows:
                data[flow] = dict(rows=dict(sorted(rows.items())), fetchedAt=dt.datetime.now(KST).isoformat())
            print(flow, len(rows), max(rows))
            if expected(today) not in rows:
                raise ValueError('최신 잠정치 미발표')
        except (ValueError, ET.ParseError) as exc:
            print(flow, exc)
            failed.append(flow)
    if any(f in data for f in LABELS):
        publish_json(DEST, data)
    if failed:
        raise SystemExit('잠정치 갱신 미완료 ' + ', '.join(failed))


if __name__ == '__main__':
    collect(dt.datetime.now(KST).date(), os.environ['CUSTOMS_TRADE_API_KEY'].strip())
