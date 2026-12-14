"""Korea Customs Service merchandise trade via Bank of Korea ECOS 901Y118."""
import datetime as dt
import json
from pathlib import Path
import time
from urllib.request import urlopen

DEST = Path(__file__).resolve().parents[2] / 'public/data/market-indicators-live/korea-trade.json'
SOURCE = '관세청 · 한국은행 ECOS 901Y118'
API = 'https://ecos.bok.or.kr/api/StatisticSearch/sample/json/kr/1/10/901Y118/M/{}/{}'
FIELDS = {'T002': ('수출금액', 'exports'), 'T004': ('수입금액', 'imports')}


def parse(rows, periods):
    result = {}
    for row in rows:
        month, code = row['TIME'], row['ITEM_CODE1']
        if (month not in periods or code not in FIELDS or row['STAT_CODE'] != '901Y118'
                or row['UNIT_NAME'] != '천불' or row['ITEM_NAME1'] != FIELDS[code][0]):
            raise ValueError('Unexpected ECOS series')
        value = int(row['DATA_VALUE'])
        field = FIELDS[code][1]
        pair = result.setdefault(month, dict(month=f'{month[:4]}-{month[4:]}'))
        if value <= 0 or field in pair:
            raise ValueError(f'Invalid trade value {month} {code}')
        pair[field] = value * 1000
    if any(len(pair) != 3 for pair in result.values()):
        raise ValueError('Incomplete trade pair')
    return result


def fetch(periods):
    for attempt in range(3):
        try:
            with urlopen(API.format(periods[0], periods[-1]), timeout=25) as response:
                data = json.load(response)
            if data.get('RESULT', {}).get('CODE') == 'INFO-200':
                return {}
            series = data['StatisticSearch']
            if int(series['list_total_count']) != len(series['row']):
                raise ValueError('Truncated ECOS response')
            return parse(series['row'], periods)
        except OSError:
            if attempt == 2:
                raise
            time.sleep(5)


def collect(today):
    periods = [f'{year}{month:02}' for year in range(today.year - 6, today.year + 1)
               for month in range(1, 13) if 0 < (today.year - year) * 12 + today.month - month <= 64]
    old = json.loads(DEST.read_text(encoding='utf8')) if DEST.exists() else {}
    if old and (old.get('source') != SOURCE or old.get('unit') != 'USD'):
        raise ValueError('Unexpected trade source or currency')
    values = {row['month'].replace('-', ''): row for row in old.get('points', [])[:-6]}
    missing = [p for p in periods if p not in values]
    # ECOS sample requests allow ten rows (two observations per month).
    for start in range(0, len(missing), 5):
        if start:
            time.sleep(1)
        values.update(fetch(missing[start:start+5]))
    points = [values[p] for p in periods if p in values]
    if (len(points) < 60 or any(p not in values for p in periods[:len(points)])
            or (old and points[-1]['month'] < old['points'][-1]['month'])):
        raise ValueError('Incomplete trade history')
    print(len(points), points[-1])
    if points != old.get('points'):
        data = dict(source=SOURCE, unit='USD', fetchedAt=dt.datetime.now(dt.timezone.utc).isoformat(), points=points)
        temp = DEST.with_suffix('.tmp')
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
        temp.replace(DEST)


if __name__ == '__main__':
    collect(dt.datetime.now(dt.timezone(dt.timedelta(hours=9))).date())
