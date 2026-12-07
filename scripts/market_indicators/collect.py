"""Collect independent series and atomically publish validated daily JSON files."""
import argparse
import datetime as dt
import json
import math
import os
from pathlib import Path
import tempfile
import adr
import fx
import krx
import session
import us

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / 'public/data/market-indicators-live'
US_INDEXES = {'nasdaq', 'sp500', 'vix', 'sox'}
US_DISPARITY = {'nasdaq', 'sp500'}
US_TREASURY = {'us10y', 'us2y'}

def validate(points, start, end, allow_zero=False):
    if not isinstance(points, list) or not points: raise ValueError('데이터가 비어 있습니다')
    previous = ''
    for row in points:
        date, value = row.get('date'), row.get('value')
        try: d = dt.date.fromisoformat(date)
        except (ValueError, TypeError): raise ValueError('날짜 형식 오류')
        if date != d.isoformat() or not start <= d <= end or date <= previous or isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value) or value < 0 or (value == 0 and not allow_zero): raise ValueError('값·날짜 순서 오류')
        previous = date
    return points

def atomic(file, value):
    file.parent.mkdir(parents=True, exist_ok=True)
    name = None
    try:
        with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=file.parent, delete=False) as handle:
            name = handle.name
            json.dump(value, handle, ensure_ascii=False, separators=(',',':'), allow_nan=False)
            handle.write('\n')
        os.replace(name, file)
    finally:
        if name and os.path.exists(name): os.unlink(name)

def run(end=None, now=None, only=None, treasury_now=False):
    now = now or dt.datetime.now(dt.timezone.utc)
    us_end = us.eastern_time(now.timestamp()).date()
    us_only = only is not None and only <= US_INDEXES | US_TREASURY
    kst_hour = now.astimezone(session.KST).hour
    if us_only:
        if end is not None: raise ValueError('미국 지표에는 --through를 사용할 수 없습니다')
        end = us_end
    else:
        completed = session.latest_session(now)
        if end is not None and end != completed: raise ValueError('완료된 최신 KRX 거래일과 요청 기준일 불일치')
        end = completed
    try: start = end.replace(year=end.year-5)
    except ValueError: start = end.replace(year=end.year-5, day=28)
    query_start = start
    stamp = now.isoformat()
    close_basis = 'KRX 정규장 ' + ('16:30' if end.isoformat() == '2026-11-19' else '15:30') + ' KST'
    sources = {
      'kospi': ('KRX 정보데이터시스템', close_basis, lambda: (krx.collect(query_start,end,'KOSPI',ROOT), stamp)),
      'kosdaq': ('KRX 정보데이터시스템', close_basis, lambda: (krx.collect(query_start,end,'KOSDAQ',ROOT), stamp)),
      'adr_kospi': ('네이버 KRX 일봉 자체 계산', close_basis + ' · 20거래일', lambda: adr.collect(start,end,'KOSPI',ROOT)),
      'adr_kosdaq': ('네이버 KRX 일봉 자체 계산', close_basis + ' · 20거래일', lambda: adr.collect(start,end,'KOSDAQ',ROOT)),
      'usdkrw': ('Yahoo Finance KRW=X', '런던 시간 기준 완료된 일별 환율 · KRX 종가 아님', lambda: (fx.collect(start,end,now),stamp)),
    }
    sources.update({
      'nasdaq': ('Yahoo Finance ^IXIC', '미국 정규장 종가 · 뉴욕 거래일 (ET)', lambda: (us.collect_index(query_start,us_end,'^IXIC',now),stamp)),
      'sp500': ('Yahoo Finance ^GSPC', '미국 정규장 종가 · 뉴욕 거래일 (ET)', lambda: (us.collect_index(query_start,us_end,'^GSPC',now),stamp)),
      'vix': ('Yahoo Finance ^VIX', '미국 정규장 종가 · 뉴욕 거래일 (ET)', lambda: (us.collect_index(query_start,us_end,'^VIX',now),stamp)),
      'sox': ('Yahoo Finance ^SOX', '미국 정규장 종가 · 뉴욕 거래일 (ET)', lambda: (us.collect_index(query_start,us_end,'^SOX',now),stamp)),
      'us10y': ('미국 재무부', '10년 만기 국채 파 수익률(%) · 뉴욕 약 15:30 호가 기준', lambda: (us.collect_treasury(query_start,target,'10'),stamp)),
      'us2y': ('미국 재무부', '2년 만기 국채 파 수익률(%) · 뉴욕 약 15:30 호가 기준', lambda: (us.collect_treasury(query_start,target,'2'),stamp)),
    })
    failures = []
    for name,(source,basis,collect) in sources.items():
        if only is not None and name not in only: continue
        # A delayed schedule or manual dispatch can reach this step before the morning round.
        if name in US_INDEXES and kst_hour < 9:
            print(f'{name}: 09:00 KST 이후 첫 수집 예정')
            continue
        if name in US_TREASURY and kst_hour < 11 and not treasury_now:
            print(f'{name}: 11:00 KST 이후 첫 수집 예정')
            continue
        query_start = start
        datafile = DEST / f'{name}.json'; metafile = DEST / f'{name}.meta.json'
        try:
            treasury = name in US_TREASURY
            target = us.latest_treasury_session(now) if treasury else us_end if name in US_INDEXES else end
            incremental = name in ('kospi','kosdaq') or name in US_INDEXES or treasury
            if (name in ('vix','sox') or treasury) and not datafile.exists() and not metafile.exists(): incremental = False
            old_points, old_meta = None, {}
            if incremental:
                old_points = json.loads(datafile.read_text(encoding='utf-8'))
                old_meta = json.loads(metafile.read_text(encoding='utf-8'))
                old_basis = ('KRX 정규장 ' + ('16:30' if old_meta.get('asOf') == '2026-11-19' else '15:30') + ' KST') if name in ('kospi','kosdaq') else basis
                if old_meta.get('source') != source or old_meta.get('basis') != old_basis or not old_points:
                    raise ValueError('검증된 기존 이력이 없어 증분 수집 불가')
                validate(old_points, dt.date.fromisoformat(old_points[0]['date']), target, allow_zero=treasury)
                if old_meta.get('asOf') != old_points[-1]['date']: raise ValueError('기존 이력 기준일 불일치')
                query_start = dt.date.fromisoformat(old_points[-1]['date'])
                if old_meta.get('status') == 'ok' and (
                    ((name in ('kospi','kosdaq') or treasury) and query_start == target)
                    or (name in US_INDEXES and query_start == us.latest_index_session(now, cash_close=name in US_DISPARITY))
                ):
                    print(f'{name}: 변경 없음')
                    continue
            points, fetched = collect()
            if incremental:
                validate(points, query_start, target, allow_zero=treasury)
                if points[0]['date'] != old_points[-1]['date']:
                    raise ValueError('기존 이력과 새 이력의 기준일이 겹치지 않습니다')
                points = old_points + [row for row in points if row['date'] > old_points[-1]['date']]
            if name not in ('adr_kospi','adr_kosdaq'):
                fetched = dt.datetime.now(dt.timezone.utc).isoformat()
            validate(points,dt.date.fromisoformat(points[0]['date']) if incremental else start,target,allow_zero=treasury)
            if treasury and points[-1]['date'] != target.isoformat():
                raise ValueError(f"미국 국채 금리 공표 지연: {points[-1]['date']} (필요 {target})")
            try:
                old_points = json.loads(datafile.read_text(encoding='utf-8'))
                old_meta = json.loads(metafile.read_text(encoding='utf-8'))
            except (FileNotFoundError, ValueError):
                old_points, old_meta = None, {}
            if (old_points == points and old_meta.get('status') == 'ok'
                and old_meta.get('source') == source and old_meta.get('basis') == basis
                and old_meta.get('asOf') == points[-1]['date']):
                print(f'{name}: 변경 없음')
                continue
            atomic(datafile,points)
            atomic(metafile, {'status':'ok','source':source,'basis':basis,'asOf':points[-1]['date'],'fetchedAt':fetched,'coverageStart':points[0]['date'],'checkedAt':stamp})
            print(f"{name}: {len(points)}일 {points[0]['date']} ~ {points[-1]['date']}")
        except Exception as e:
            failures.append(name)
            previous = {}
            try: previous = json.loads(metafile.read_text(encoding='utf-8'))
            except (FileNotFoundError,ValueError): pass
            if not datafile.exists(): atomic(datafile,[])
            atomic(metafile, {**previous,'status':'error','source':source,'basis':basis,'checkedAt':stamp,'error':str(e)})
            print(f'{name}: 수집 실패 · 기존 결과 유지 · {e}')
    return failures

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='KRX 정규장 및 환율 이력을 수집합니다')
    parser.add_argument('--through', help='최신 완료 거래일 확인용 YYYY-MM-DD')
    parser.add_argument('--treasury-now', action='store_true', help='수동 복구: 11시 전에도 완료 공표일의 공식 국채 금리를 확인합니다')
    parser.add_argument('--only', nargs='+', choices=['kospi','kosdaq','adr_kospi','adr_kosdaq','usdkrw','nasdaq','sp500','vix','sox','us10y','us2y'])
    args = parser.parse_args()
    try:
        bad = run(dt.date.fromisoformat(args.through) if args.through else None, only=set(args.only) if args.only else None, treasury_now=args.treasury_now)
        raise SystemExit(1 if bad else 0)
    except Exception as error:
        print(f'수집 중단: {error}')
        raise SystemExit(1)
