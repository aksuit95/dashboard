# 일별 자동 갱신

국채 금리는 공식 연별 XML이 404를 반환하거나 최신 완료 공표일을 빠뜨리면 같은 미 재무부의 연별 CSV로 재확인합니다. 두 경로 모두 최신 2년물·10년물 값을 확인하지 못하면 이전 정상 자료를 유지합니다. 오전 8시 전 수동 복구는 `python scripts/market_indicators/collect.py --only us10y us2y --treasury-now`로 실행하며, 완료 공표일 검증은 동일하게 적용합니다.

| 항목 | 한국시간 | 실행 위치 |
| --- | --- | --- |
| NASDAQ·S&P 500 이격도와 VIX·SOX | 매일 08:00 최초 조회 | GitHub Actions `market-indicators-us.yml` |
| 미국 장단기 금리차 | 매일 08:00 최초 조회 | GitHub Actions `market-indicators-us.yml` |
| 미국 ADR·환율 | 정규장 마감 25분 후 (통상 서머타임 05:25, 표준시 06:25). 미반영 시 1시간 후와 09:00 재시도 | GitHub Actions `proxy-us-close.yml` (뉴욕 13:25·16:25·17:25, 평일), `market-indicators-us.yml` (09:00) |
| 한국 프록시 종가·섹터·미너비니·시가총액 | 평일 16:00 · 16:20·17:00·다음 날 07:30 Worker 점검, 20:40 Actions 복구 | GitHub Actions `sector-daily.yml` · Cloudflare Worker `dashboard-sector-close-backup` |
| 증시자금·신용융자·국내 주식형 펀드 | 평일 18:30. 미반영 지표는 19:30·20:30과 21:20에 재시도 | Windows 작업 `Dashboard FreeSIS Market Liquidity`, GitHub Actions `market-liquidity-kofia.yml` (21:20) |
| 코스피·코스닥 지수와 주간 파생 통계 | 평일 18:30 | GitHub Actions `market-liquidity-daily.yml` |
| ETF 보유종목·발행 좌수·순자산 | KRX 거래일 10:05에 직전 거래일 자료 수집 | GitHub Actions `etf-holdings-daily.yml` |
| CNN 공포·탐욕 지수 | 매일 오전 8시 | Vercel Cron `/api/cron/fear-greed` (`0 23 * * *`, UTC) |

국내 종가 작업은 수집 전후에 jobs/close-status.ts로 각 화면의 기준일과 구성종목, 종가, 시총을 대조합니다. Worker는 운영 브랜치의 data/sectors/board.json과 data/close-status.json을 함께 확인합니다. 미완료 항목이 있고 대기·실행 중인 국내 종가 작업이 없을 때만 실행을 요청합니다. 다음 날 오전 점검은 화~토요일 07:30 KST에 전날 거래분을 확인합니다. 보완 실행 시 완료된 항목은 건너뛰며 당일 가격이 없으면 결측으로 남깁니다.

DART 기업 목록을 받을 수 없으면 7일 이내의 저장된 고유번호를 사용합니다. 실적 일정은 보통주 목록과 대조하고 공시는 다시 조회합니다. USD 재무제표의 분석용 추정치는 FRED DEXKOUS 일별 환율 중 기말 마지막 관측치와 연초부터 해당 기간까지의 평균을 사용합니다. 기초·기말 현금의 환산 차이는 환율효과에 포함합니다. 원문 금액은 USD로 별도 보존합니다.

프록시 작업은 `data/proxy-close/board.json`을 검증 후 커밋해 Vercel에 배포합니다. 한국 종가는 KRX Open API와 네이버 KRX 정규장 이력을 대조합니다. Open API 접속 실패·미발표 시 네이버 KRX 정규장 종가를 사용하고 화면에 출처를 표시합니다. 통상 가격 기준은 **KRX 15:30**이고 수집 시각은 별도로 표시합니다. 국내 배치는 저장된 ADR·환율을 유지합니다.

미국 배치는 저장된 국내 종가를 사용합니다. Yahoo Finance의 SKHY 정규장 종가와 같은 마감 시각에 끝나는 USD/KRW 5분 봉을 함께 확인합니다. 기존 환율 이력은 그대로 두고 새 세션의 값부터 마감 시각에 맞춥니다. 뉴욕 13:25 예약은 조기폐장일의 첫 수집에 사용합니다. 휴장이나 수집을 이미 완료한 날에는 기존 결과를 재사용합니다. 한쪽 자료가 지연되면 마지막 정상 비교를 표시하고 배치 로그에 누락을 남깁니다. 한국·미국 워크플로는 같은 concurrency 그룹을 사용합니다.

GitHub 예약 및 Vercel 배포는 지연될 수 있습니다. `KRX_API_KEY`는 GitHub Actions Secrets에 필요합니다. `npm run proxy-close:export`로 로컬에서 수동 수집할 수 있습니다. 화면 조회는 배포된 파일만 읽습니다. 데이터 수집 전에 가격·과거 이력을 KRX 정규장 기준으로 확인하며 기존 Yahoo 국내 가격이나 통합 종가 캐시는 사용하지 않습니다.

NASDAQ·S&P 500·VIX·SOX의 첫 수집은 모두 08:00 KST 이후입니다. 예약·수동 실행이 08:00 전에 시작되면 네 지수는 다음 회차까지 수집을 보류합니다. NASDAQ·S&P 500은 해당 뉴욕 거래일의 정규장 종료 이후 발행된 시세와 일봉 종가가 일치해야 게시합니다. 각 지수는 최신 완료 거래일의 정상 저장본이 있으면 원본을 다시 요청하지 않습니다.

VIX·SOX는 `public/data/market-indicators-live/{vix,sox}.json`과 대응하는 `.meta.json`을 사용합니다. 페이지 조회 중 Yahoo를 직접 호출하던 `risk-history-us-v1` 캐시는 사용하지 않습니다. 수집기는 요청한 심볼·USD 통화·지수 유형·거래소 시간대(VIX Chicago, SOX New York), 완료 거래일과 최신성까지 확인합니다. 뉴욕 17시 전의 당일 일봉은 제외합니다. 원본 응답이 최신 완료 거래일보다 뒤처지면 기존 파일을 유지하고 실패를 기록합니다. 화면은 수집 실패나 게시본 지연을 경고하고 마지막 유효 종가와 실제 수집 시각을 표시합니다. 수동 복구는 `python scripts/market_indicators/collect.py --only vix sox`입니다.

CNN 예약에는 Vercel Production 환경의 `CRON_SECRET`이 필요합니다. Hobby Cron은 오전 8시부터 9시 사이에 실행될 수 있습니다. 실패는 View Logs에서 확인하며 최초 요청도 같은 일별 수집을 시도합니다.

개별종목 밸류에이션과 현금·재무건전성의 시총은 KRX 웹 통계 공통 저장 파일을 사용합니다. GitHub Secrets에 `KRX_ID`, `KRX_PW`가 필요합니다. 종가·상장주식수·시총과 상위 종목의 정규장 종가를 검증하며, 소수 종목의 불일치는 해당 종목만 결측으로 두고 대량 결측이나 전체 조회 오류 시 이전 파일을 유지합니다. 재무 공시와 QuantiWise 원본은 별도 갱신합니다.

수급은 IP 허용 정책 때문에 이 PC의 Windows 작업 스케줄러에서 16:00 이후 실행합니다. KRX 시세와 지수는 KRX 웹 통계로 수집하고 상위 10종목의 종가는 네이버 KRX 정규장 종가와 대조합니다. `C:\dashboard\.env`에 `KRX_ID`, `KRX_PW` 및 토스 인증정보가 필요합니다. 실패 화면만 1시간마다 재시도하며 PC가 켜져 있고 로그인 상태여야 합니다.

금융투자협회 FreeSIS는 로그인 없이 조회합니다. Windows 수집기는 예탁금·신용융자, ETF 포함·제외 순설정액, 설정원본, 순자산을 별도로 확인하고 `data/market-liquidity/kofia.json`만 커밋합니다. 협회가 공표한 각 지표의 기준일을 유지하며, 실패하면 마지막 정상 수치와 실패 상태를 게시합니다. Windows 작업은 PC가 켜져 있고 사용자가 로그인한 상태에서 실행합니다. 설치는 배포 후 `jobs/market-liquidity-kofia-install.ps1`을 실행하고, 로그는 `C:\dashboard\tmp\market-liquidity-kofia-scheduled.log`에서 확인합니다. GitHub 보완 실행은 저녁 회차가 확인된 지표를 건너뜁니다.

ADR 일봉의 최신 종가가 비어 있으면 Yahoo의 `regularMarketPrice`만 검토합니다. 미국 동부 거래일·정규장 시작/종료 시각·실제 거래 시각·USD 통화를 확인하고 장이 완료된 경우에만 종가로 사용합니다. 프리마켓·애프터마켓 가격은 사용하지 않습니다. 검증이 실패하면 저장본을 보존합니다.

## Cloudflare의 추가 GitHub Actions 보완 예약

`dashboard-actions-backup`은 기존 GitHub 예약이 지나면 아래 시각부터 5분 간격으로 상태만 확인합니다. 표의 시작 시각부터 25분 동안 확인하며, 공매도는 같은 동시 실행 그룹을 사용하는 두 작업이 순서대로 처리될 수 있도록 자정 전까지 확인합니다. 같은 회차에서 이미 API로 실행을 요청한 작업은 다시 호출하지 않습니다.

| 워크플로 | 보완 확인 시작(KST) | 자료 확인 기준 |
| --- | --- | --- |
| `stock-radar-daily.yml` | 평일 18:20·08:40 | KRX 종가 레이더와 시장 폭 저장 파일의 완료 거래일 |
| `market-liquidity-daily.yml` | 평일 18:50 | KOSPI·KOSDAQ 종가와 주간 파생 통계의 거래일 |
| `market-liquidity-kofia.yml` | 평일 21:40 | 직전 완료 거래일의 FreeSIS 여섯 지표와 정상 조회 시각 |
| `short-selling-daily.yml`, `short-selling-kosdaq150-daily.yml` | 평일 각각 20:20·20:30 | 각 시장의 공매도 거래 기준일 |
| `market-alerts.yml` | 평일 21:30 | 20:10 이후 시장경보 스냅샷 |
| `etf-holdings-daily.yml` | KRX 거래일 10:25 | 직전 KRX 거래일의 정상 수집 기록 |
| `pension-disclosures.yml` | 매일 18:50 | 해당 월 DART 공시 조회 완료 시각 |
| `events-daily.yml` | 매일 02:50·03:30 | 한국·미국 전체 피드의 당일 회차 갱신 시각과 수집 오류 |
| `proxy-us-close.yml` | 뉴욕 16:45·17:45, 조기 폐장일은 13:45도 확인 | ADR·환율의 뉴욕 거래일 |
| `us-sector-daily.yml` | 화~토 07:00 | 미국 섹터 종가 저장 파일의 뉴욕 거래일 |
| `market-indicators-us.yml` | 지수·금리 08:20 | 08:00 회차의 미국 지수·국채 금리 기준일과 성공 상태 |

보완 Worker는 위 작업을 직접 수집하지 않습니다. 운영 브랜치의 자료가 빠져 있고 해당 워크플로와 동시 실행 그룹이 비어 있을 때 GitHub API로 기존 작업을 호출합니다. 조회 오류나 확인되지 않은 거래소 달력이 있으면 해당 호출을 건너뜁니다. Vercel 배포와 Windows 작업은 각 배치가 원래 사용하는 경로에서 운영합니다.

`workers/actions-backup/wrangler.toml`의 단일 Cron이 위 회차를 처리합니다. Worker secret은 국내 종가 보완 Worker와 같은 저장소의 `GITHUB_WORKFLOW_TOKEN`을 사용합니다. `config/market-calendar.ts`에서 거래소 달력을 갱신한 뒤 두 Worker를 다시 배포합니다.
