# 일별 자동 갱신

| 항목 | 한국시간 | 실행 위치 |
| --- | --- | --- |
| NASDAQ·S&P 500 이격도 | 정규장 마감 5분 뒤 수집 시도. 서머타임 05:05, 표준시 06:05. 조기 폐장 시 동일하게 마감 5분 뒤 | GitHub Actions `market-disparity-us-close.yml` (뉴욕 시간 13:05·16:05, 휴장 및 마감 전 건너뜀) |
| 미국 ADR·환율·VIX·SOX·국채 금리 | 매일 오전 9시 | GitHub Actions `market-indicators-us.yml` (`0 0 * * *`, UTC). NASDAQ·S&P 500 종가가 누락되었으면 이 배치에서 다시 수집 |
| 한국 프록시 종가·섹터·미너비니·시가총액 | 평일 오후 4시 | GitHub Actions `sector-daily.yml` (`0 7 * * 1-5`, UTC) |
| CNN 공포·탐욕 지수 | 매일 오전 10시 | Vercel Cron `/api/cron/fear-greed` (`0 1 * * *`, UTC) |

프록시 작업은 `data/proxy-close/board.json`을 검증 후 커밋하고 Vercel Git 배포를 유발합니다. 한국의 기준일 KRX Open API 종가와 네이버 명시적 정규장 종가 이력을 대조합니다. 가격 기준은 **KRX 15:30**이며 수집 시각과 구분합니다. 한국·미국 휴장일은 해당 시장의 직전 완료 거래일을 사용합니다. ADR은 미국 종가, 환율은 Yahoo 일별 값이며 각각의 날짜를 표시합니다. KRX Open API 접속 실패·미발표 시 네이버 KRX 정규장 종가만 사용하며 출처를 표시합니다. 자료 누락·두 국내 소스 불일치·미국 종가 지연 시 기존 정상 파일을 유지하고 실패를 기록합니다. 한국·미국 GitHub 워크플로는 같은 concurrency 그룹으로 파일 업데이트 충돌을 방지합니다. 오전 미국 작업은 저장된 검증된 KRX 종가를 유지하며 ADR·환율만 갱신하고 미국 지표와 같은 커밋으로 배포합니다. `proxy-us-close.yml`은 수동 복구용이며 별도 예약은 없습니다.

GitHub 예약 및 Vercel 배포는 지연될 수 있습니다. `KRX_API_KEY`는 GitHub Actions Secrets에 필요합니다. `npm run proxy-close:export`로 로컬에서 수동 수집할 수 있습니다. 화면 조회는 배포된 파일만 읽습니다. 데이터 수집 전에 가격·과거 이력을 KRX 정규장 기준으로 확인하며 기존 Yahoo 국내 가격이나 통합 종가 캐시는 사용하지 않습니다.

NASDAQ·S&P 500은 해당 뉴욕 거래일의 정규장 종료 이후 발행된 시세와 일봉 종가가 일치하면 게시합니다. 원본이 늦으면 3분 간격으로 최대 네 번 다시 확인합니다.

VIX·SOX는 `public/data/market-indicators-live/{vix,sox}.json`과 대응하는 `.meta.json`을 사용합니다. 페이지 조회 중 Yahoo를 직접 호출하던 `risk-history-us-v1` 캐시는 사용하지 않습니다. 수집기는 요청한 심볼·USD 통화·지수 유형·거래소 시간대(VIX Chicago, SOX New York), 완료 거래일과 최신성까지 확인합니다. 뉴욕 17시 전의 당일 일봉은 제외합니다. 원본 응답이 최신 완료 거래일보다 뒤처지면 기존 파일을 유지하고 실패를 기록합니다. 화면은 수집 실패나 게시본 지연을 경고하고 마지막 유효 종가와 실제 수집 시각을 표시합니다. 수동 복구는 `python scripts/market_indicators/collect.py --only vix sox`입니다.

CNN 예약에는 Vercel Production 환경의 `CRON_SECRET`이 필요합니다. Hobby Cron은 오전 10시부터 11시 사이에 실행될 수 있습니다. 실패는 View Logs에서 확인하며 최초 요청도 같은 일별 수집을 시도합니다.

개별종목 밸류에이션과 현금·재무건전성의 시총은 KRX 웹 통계 공통 저장 파일을 사용합니다. GitHub Secrets에 `KRX_ID`, `KRX_PW`가 필요합니다. 종가·상장주식수·시총과 상위 종목의 정규장 종가를 검증하며, 소수 종목의 불일치는 해당 종목만 결측으로 두고 대량 결측이나 전체 조회 오류 시 이전 파일을 유지합니다. 재무 공시와 QuantiWise 원본은 별도 갱신합니다.

수급은 IP 허용 정책 때문에 이 PC의 Windows 작업 스케줄러에서 16:00 이후 실행합니다. KRX 시세와 지수는 KRX 웹 통계로 수집하고 상위 10종목의 종가는 네이버 KRX 정규장 종가와 대조합니다. `C:\dashboard\.env`에 `KRX_ID`, `KRX_PW` 및 토스 인증정보가 필요합니다. 실패 화면만 1시간마다 재시도하며 PC가 켜져 있고 로그인 상태여야 합니다.

ADR 일봉의 최신 종가가 비어 있으면 Yahoo의 `regularMarketPrice`만 검토합니다. 미국 동부 거래일·정규장 시작/종료 시각·실제 거래 시각·USD 통화를 확인하고 장이 완료된 경우에만 종가로 사용합니다. 프리마켓·애프터마켓 가격은 사용하지 않습니다. 검증이 실패하면 저장본을 보존합니다.
