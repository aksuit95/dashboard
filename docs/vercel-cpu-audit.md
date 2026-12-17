# Vercel Active CPU 점검 · 2026-12-17

## 결론

트래픽이 몰리거나 장중 탭을 오래 유지하면 무료 한도에 부담을 줄 수 있는 구조였다. 수정 전 Next.js 15.5.28 프로덕션 빌드에서 페이지 33개와 API 37개가 모두 동적이었다. 일부 API는 이미 CDN 또는 데이터 캐시를 썼다. 수정 후 페이지 21개를 정적 생성하고 5개에 ISR을 적용했다. 7개는 SSR을 유지했다. API는 37개 모두 동적 핸들러이며 그중 29개는 성공 응답에 조건부 CDN 캐시를 설정한다. Next 내부 오류 화면과 경로 매개변수를 펼친 URL은 개수에서 제외했다.

[Vercel 과금 기준](https://vercel.com/docs/functions/usage-and-pricing)에 따르면 Hobby의 월 Active CPU 4시간은 14,400 CPU초다. 외부 응답을 기다리는 시간과 실제 JSON 파싱·검증·집계·렌더링 시간은 구분해야 한다. 월 10만 건이 실제 함수를 실행하면 건당 평균 144ms, 50만 건이면 28.8ms에서 한도에 도달한다. 다른 함수와 재생성 작업까지 포함하는 단순 예시다. 실제 운영 사용량과 초과 여부는 이 저장소만으로 확정할 수 없다.

## 페이지별 변경

수정 전에는 공통 레이아웃이 모든 경로에 [요청별 렌더링](https://nextjs.org/docs/15/app/api-reference/file-conventions/route-segment-config)을 강제했다. 이 설정을 제거하고 사이드바 자동 프리페치를 껐다. 수집 버튼은 수집 상태 페이지만 무효화한다.

| 경로 | 수정 후 | 브라우저 또는 서버에서 하는 일 |
|---|---|---|
| `/` | 정적 | 장중 현황으로 이동 |
| `/market-live` | 정적 | 장중 보드, 해외 요약, 섹터 리플레이 별도 조회 |
| `/proxy`, `/futures`, `/single-stock` | 정적 | 각 시세 API를 조회하고 프록시 차트는 선택 시 추가 조회 |
| `/market-hours`, `/memory`, `/trade`, `/short-selling` | 정적 | 브라우저 시계 또는 배포 파일 사용 |
| `/briefing` | 정적 | 자동 이력 조회, 수동 보고서는 사용자 요청 시 생성 |
| `/financials`, `/investment-risk` | 정적 | 재무 요약, 선택 종목 상세 또는 위험 관련 자료 조회 |
| `/investor-flow/[universe]`, `/investor-flow/[universe]/stocks` | SSG | kospi200·kosdaq150 총 4개 URL 생성, 수급 데이터는 별도 조회 |
| `/investor-flow/pension` | 정적 | 공시 API 조회 |
| `/minervini`, `/rising`, `/stock-returns` | 정적 | 유니버스별 게시 자료 조회. 미너비니는 두 시장을 함께 표시 |
| `/valuation`, `/valuation/sectors`, `/valuation/stocks` | 정적 | 지수, 섹터, 종목 자료 및 선택한 차트 요청 |
| `/adr`, `/risk` | ISR 300초 | 게시 지표와 기준일 검증. 공포·탐욕 일일 지수는 별도 조회 |
| `/etf-holdings`, `/index-technical`, `/stock-radar` | ISR 300초 | 보유 자료, 기술지표 계산, 레이더 목록과 게시 상태 |
| `/events`, `/market-liquidity` | SSR | 국가와 탭 쿼리별로 달력·발표 자료를 렌더링. 운영에서는 게시 파일 사용 |
| `/health` | SSR | 최신 게시 상태 및 SQLite 이력 조회. 수동 수집은 별도 서버 액션 |
| `/stock-changes` | SSR | 검색·필터별 출력. 같은 인스턴스와 같은 분에 기본 분석을 공유하고 1일·5일 순위는 따로 재사용 |
| `/stock-changes/history` | SSR | 보관 순위와 성과 조회. 종목별 KRX 기간 조회에 기존 300초 데이터 캐시 |
| `/value-investing`, `/value-investing/[code]` | SSR | 선택 조건에 따라 분석. 검증된 배포 파일을 인스턴스에서 재사용 |

정적 화면의 HTML을 읽는 일반 크롤러는 화면 렌더링 함수를 실행하지 않는다. JavaScript를 실행하면 클라이언트의 데이터 요청도 발생한다. SSR 경로는 새로고침·직접 접근·쿼리 변경·크롤링 때 계속 실행된다. [ISR 동작](https://nextjs.org/docs/15/app/guides/incremental-static-regeneration)상 5분 뒤 첫 방문자는 이전 페이지를 받을 수 있고 그 요청이 재생성을 시작한다. 5분 간격의 예약 작업이 아니다. 게시 파일 자체는 새 배포로 갱신된다.

## API별 변경

경로는 모두 `/api` 기준이다. 시간은 초 단위로 정상 응답에 적용하는 최대 CDN 수명이다. 새 정책은 [Vercel-CDN-Cache-Control](https://vercel.com/docs/caching/cache-control-headers)을 사용하며 브라우저는 재검증한다. 개발 환경과 로컬 파일 조회에는 새 공유 캐시를 적용하지 않는다. 요청 URL, 쿼리, 리전 및 캐시 상태가 다르면 같은 자료도 함수를 다시 실행할 수 있다. 데이터 캐시는 함수 내부 계산을 줄이며 CDN 적중은 함수 진입 자체를 줄인다.

| 경로 | 수정 전 → 후 | 캐시가 없을 때의 처리 |
|---|---|---|
| `/market-live` | 장중 15, 장외 없음 → 장중 15, 마감 직후 60, 이후 300 | KRX 지수와 종목 시세 수집, 종가 검증, 등락·섹터 집계. 세션 불일치·미확정 시 공유 안 함 |
| `/market-live/archive` | 기존 유지 | 당일 분봉 복원·거래정지 확인·종가 병합. 장중 보통 최대 180, 날짜 지정 저장본 3600, 대기·누락 시 짧게 재시도 |
| `/futures/board`, `/proxy/board`, `/proxy/candles` | 60 유지 | 외부 시세·캔들 수집 및 가공. 해외 요약과 전체 보드는 서로 다른 쿼리 |
| `/proxy/adr-premium`, `/proxy/samsung-preferred` | 60 유지 | 배포한 국내·해외 종가 및 환율 자료 조회 |
| `/single-stock/board` | 없음 → 60 | 개별 ETF와 기초 종목 외부 조회. 기초 가격 전부 결측 시 공유 안 함 |
| `/fear-greed` | 일별 데이터 캐시 → CDN 300 추가 | 08시 KST까지 유효. CNN 조회와 SQLite 저장, 실패 시 이전 값 표시 |
| `/financials`, `/financials/[code]` | 없음 → 300 | 코스피·코스닥 파일 약 51.9MB·32.8MB 중 해당 시장 검증 후 시총 결합·요약 또는 기업 상세 반환 |
| `/investment-risk`, `/investment-risk/outlook` | 없음 → 300 | 종가 지도 또는 가격 이력·양 시장 재무 시나리오 계산. 누락 응답은 새 공유 캐시 제외 |
| `/investor-flow`, `/investor-flow/toss` | 없음 → 300 | 약 22MB 배포 파일 검증, 압축 해제. 파일이 없으면 SQLite 조회. 화면은 `include=toss` 한 번만 사용 |
| `/investor-flow/pension` | 60 유지 | 게시 공시 읽기 |
| `/minervini`, `/rising` | 없음 → 300 | 스냅샷 검증 또는 연속 상승·시총 집계. 미너비니 대기 응답은 공유 안 함 |
| `/stock-changes` | 없음 → 60 | 여러 게시 자료의 신호와 순위 계산. 화면과 같은 분석 코드, 요청별 필터는 재사용 범위 밖 |
| `/stock-radar/[code]` | 없음 → 300 | 약 5.9MB 파일 검증 후 기간별 일봉 추출. 기준일 및 게시 시점 불일치 시 409 유지 |
| `/stock-returns` | 없음 → 300 | 시장별 등락률 게시본, 이전 기준일 자료는 최대 60 |
| `/valuation`, `/valuation/stocks` | 없음 → 300 | 배포 JSON을 직렬화. 엑셀 변환은 별도 작업 |
| `/valuation/sectors`, `/valuation/us-sectors` | 없음 → 300 | 일자별 스냅샷 조회, 국내 지수 수익률 및 시총 결합 |
| `/valuation/stocks/market-caps`, `/valuation/stocks/history`, `/valuation/stocks/annual-estimates` | 없음 → 300 | 저장 시총 검증, 과거 거래일 매핑, 종목 추정치 선별 |
| `/valuation/stocks/candles` | CDN 60 및 데이터 캐시 300 유지 | 종목과 기준일에 따라 KRX 일봉 요청 |
| `/briefing` | 공유 안 함 | 수동 기간별 집계 및 누락 지수 보완 조회 |
| `/briefing/automatic`, `/briefing/automatic/pdf` | 공유 안 함 | 게시 파일과 삭제 상태 반영. 로컬 변경 권한·PDF 응답 유지 |
| `/cron/fear-greed`, `/cron/investor-flow`, `/cron/minervini`, `/cron/sectors`, `/cron/proxy-close/[market]` | 공유 안 함 | 인증 후 수집 또는 게시 상태 점검. vercel.json의 예약은 공포·탐욕 하루 한 번뿐 |

## 로컬 검증

- 수정 전·후 `npm run build` 성공. 최종 `npm run lint` 통과. 전체 테스트 746개 통과 후, 종목 변화 계산 공유 테스트를 추가하고 관련 25개를 다시 실행해 모두 통과했다.
- 프로덕션 빌드를 로컬에서 VERCEL=1로 실행해 17개 요청을 확인했다. 루트는 307로 이동했고 장중 현황과 수급 페이지에서 Next 캐시 HIT, 위험 지표와 종목 레이더에서 ISR 300초를 확인했다. 잘못된 시장 경로는 404, 잘못된 지수 API는 공유 헤더 없는 400을 반환했다.
- 코스피200 종목과 코스닥150 지수의 수급 본문·상세가 각각 같은 2026-12-16 KRX 기준일로 응답했다. 재무·투자위험·수급 응답의 Vercel 전용 캐시 수명은 299~300초, 종목 변화 응답은 59초였다. 로컬 검증은 원본 서버의 헤더와 Next 캐시를 확인하는 범위다. Vercel에 배포하거나 실제 CDN 적중률을 측정하지 않았다.

## 자동 요청과 비용 확인

- 장중 현황을 한 번 열고 다른 탭이나 화면으로 이동해도 장중에는 15초 주기로 요청하던 동작을 없앴다. 정상 응답 기준으로 1시간당 최대 약 240건의 불필요한 **브라우저 요청**을 줄인다. 실제 함수 호출 절감량은 CDN 적중률에 따라 다르다.
- 보이는 장중 화면에서 KRX 시세는 15초, 마감 직후 30분 동안은 1분, 그 뒤에는 15분 주기로 확인한다. 개장·동시호가·마감 경계를 반영한다. 화면을 떠나 있는 동안 급등 감지용 표본이 쌓이지 않아 복귀 직후 일부 단기 비교는 관측값이 충분해질 때까지 비어 있을 수 있다.
- 섹터 리플레이는 첫 장 상태 확인 시 중복 조회를 없애고 장중 1분에서 3분으로 조정했다. 종가 반영 대기가 길어지면 15분으로 늘린다. 해외 요약은 거래 시간이 달라 보이는 화면에서 1분을 유지한다.
- 글로벌·프록시·단일종목 시세는 숨긴 탭에서 중지하고 진행 중 요청이 겹치지 않게 했다. 단일종목은 기초 종목 종가 확인 후 장외 주기를 늘린다. ADR 괴리율은 미국 종가 또는 환율이 미반영이면 3분마다 재확인한다. 공포·탐욕은 08시 KST를 기준으로 탭 복귀 중복 조회를 줄였다. 섹터는 게시 시각 경과 시 확인한다. 화면 시계, 브라우저의 외부 웹소켓 및 정적 파일 읽기는 서버 함수 폴링에서 제외했다.
- KRX 15:30 종가, 예외일, 결측과 원본 수집 시각을 정하는 계산은 변경하지 않았다. 새 CDN 정책은 국내 세션 경계와 16시 게시 기준을 고려한다. 분석에 쓰는 파일은 배포별 서버 인스턴스에서 검증 후 재사용한다. 콜드 스타트나 다른 인스턴스에서는 다시 읽으며 메모리 사용량이 늘 수 있다.
- 로컬 Node 24에서 VERCEL=1로 같은 프로세스의 CPU 시간을 표본 측정했다. 코스피 재무 상세 첫 조회 1,219ms, 다른 종목 후속 조회 15ms였다. 그 뒤 종목 변화 공통 분석은 처음 2,579ms, 같은 분의 후속 두 건은 각각 반올림해 0ms였다. 렌더링·네트워크를 제외한 단일 실행 예시며 운영 비용 예측값이 아니다.
- 배포 후 동일 URL에 일반 GET 요청을 반복해 [CDN 상태](https://vercel.com/docs/caching/cdn-cache)를 나타내는 `x-vercel-cache`를 확인한다. Vercel Usage의 Active CPU와 함수 호출 수를 같은 거래 시간대의 변경 전후로 비교한다. 우선 확인할 경로는 장중 보드·리플레이, 종목 변화와 이력, 재무 및 투자위험 분석이다.
