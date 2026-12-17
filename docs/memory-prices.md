# 메모리 가격 화면

글로벌 · 야간 시장의 /memory에서 DRAM과 NAND를 두 열로 비교한다. 좁은 화면에서는 한 열로 배치한다. DDR4는 각각 선택하고 NAND는 스팟과 계약가에 하나의 규격을 적용한다. 기본값은 MLC 64Gb(8Gx8)이고 MLC 32Gb(4Gx8)로 변경할 수 있다. 동일 규격의 스팟이 없는 128Gb는 수집 이력에만 남긴다. DDR5는 화면 맨 위에 별도로 배치한다.

## DDR5

DDR5는 칩당 USD로 표시한다. 스팟은 16Gb (2Gx8) 4800/5600이며 계약가는 16Gb 고정가격이다. 계약가의 속도 등급은 확인되지 않았다. 기존 8GB SO-DIMM은 module8GBContract에 분리해 보존하며 chipContract와 합치지 않는다. 월별 자료의 time은 기준월이며 날짜 키는 차트용 월말 좌표다.

- 2025년 1~3월은 [VLSI Korea Research의 정부 발표 고정가격](https://market.vlsi.kr/ko/markets/memory/ddr5-16gb-die/)을 사용한다. 같은 표에서 보고된 신규 월을 추가하고 기존 원본 정밀도를 유지한다. 표가 지연되면 최신 기준월을 유지한다.
- 2025년 4월~2026년 9월은 TEAMGROUP의 TrendForce 16Gb(2Gx8) 차트([2분기 18쪽](https://file.teamgroupinc.com/about/corporate-information-session/2026/2026-q2-tw.pdf#page=18), [4분기 17쪽](https://file.teamgroupinc.com/about/corporate-information-session/2026/2026-q4-tw.pdf#page=17))를 사용한다. 2025년 7~8월은 반올림된 5.3 대신 원본 5.25를 사용한다. 2026년 4월 전망치는 제외하고 후속 자료의 35를 사용한다.
- 2026년 10~11월은 [산업통상부 수출입 동향](https://ksgc.co.kr/press/156791678)의 50달러, 51달러를 사용한다. 최초 이력은 board.json에 출처와 함께 저장한다.

## 수집과 갱신

- 최초 이력은 [TrendForce 공개표 기록](https://github.com/gregthomasschuck-cell/memory-price-tracker/blob/main/data/prices.csv)의 updated와 avg를 사용했다. 신규 구축 시에만 python jobs/memory_prices.py 경로/prices.csv로 이력을 추가한다.
- 평일 20시 45분 KST에 GitHub Actions에서 python jobs/memory_prices.py를 실행한다. 로컬에서도 같은 명령으로 갱신할 수 있다. 배포본에는 data/memory/board.json 변경을 반영하는 새 빌드가 필요하다.
- [DRAMeXchange](https://www.dramexchange.com/) 스팟 표의 Session Average와 공개 계약표의 show_avg를 USD로 저장한다. 날짜는 원본 표의 대만 시각이다. 날짜가 같으면 늦은 회차를 남긴다. 하나라도 규격이나 가격 검증에 실패하면 이전 파일을 보존하고 작업을 실패 처리한다.
- 계약가 공개가 지연돼도 이후 날짜를 채우지 않는다. 각 차트의 첫 관측값부터 마지막 관측값까지의 변화를 표시하며, 선은 실제 관측값 사이를 연결한다. 수집 누락 시 원본 최신 표만으로 과거 가격을 복구할 수 없으므로 공개 이력과 대조한다.

## 장기 이력

python jobs/memory_backfill.py prices.csv memory.json history_contract.csv 명령으로 초기 자료를 보강했다. 가격표 CSV는 위의 최초 이력 파일이며 추가 자료는 [memory-spot](https://github.com/inandout-kr/memory-spot/blob/main/data/memory.json)의 DRAMX 스팟과 [월별 계약가](https://github.com/gregthomasschuck-cell/memory-price-tracker/blob/main/data/history_contract.csv)다. 월별 보도 가격은 개별 출처를 저장한다.

기존 스팟 이력과 겹치는 구간을 비교한 뒤 최초 관측일 이전 자료만 넣는다. 과거 스팟은 일부 날짜만 존재한다. 월 단위 자료는 그래프 위치만 월말에 두고 time은 YYYY-MM으로 보존한다. 같은 달의 원본 가격표가 있으면 원본을 우선한다.


## NAND 동일 규격 이력

2025년 1월부터 2026년 7월까지의 19개월은 Internet Archive에 보관된 TrendForce 공개표에서 확보했다. 각 관측값의 source에 해당 보관본을 저장했다. NAND Flash Contract Price in Memory Card/UFD 표의 Last Update(UTC+8)와 NAND 64Gb 8Gx8 MLC 및 NAND 32Gb 4Gx8 MLC 행의 Average를 사용했다. 2026년 8월 이후는 기존 공개표 수집값이다. 전체 이력을 복원할 때는 저장소의 board.json을 기준으로 한다. 과거 보관본은 일일 수집 대상에 포함되지 않는다.
