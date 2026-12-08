import krxLateCloses from "./krx-late-closes.json";

// The 2026 calendar was reviewed on 2026-11-03. Each supported year has its own holiday entries.
// Constitution Day restoration: https://www.mofa.go.kr/us-newyork-ko/brd/m_4237/view.do?seq=1348072
// https://www.kasi.re.kr/kor/post/newsMaterial/32031
// https://nasdaqtrader.com/Trader.aspx?id=Calendar
// KRX also closes on Labour Day, election day and the final business day of the year.
export const KR_CALENDAR_YEARS = [2026, 2027] as const;
export function hasKrxCalendar(date: string): boolean {
  const year = Number(date.slice(0, 4));
  return KR_CALENDAR_YEARS.some(reviewedYear => reviewedYear === year);
}
// KRX notice: https://kind.krx.co.kr/external/2026/11/05/000141/20261105000216/99303.htm
export const KR_CSAT_2026 = "2026-11-19";
// KRX notice: https://kind.krx.co.kr/external/2025/10/30/000102/20251030000137/99303.htm
const KR_CSAT_LATE_CLOSES = new Set(krxLateCloses);
export function krxCloseTime(date: string): "15:30" | "16:30" {
  return KR_CSAT_LATE_CLOSES.has(date) ? "16:30" : "15:30";
}
export function krxCloseTimeKst(date: string): `${ReturnType<typeof krxCloseTime>} KST` {
  return `${krxCloseTime(date)} KST`;
}
export function krxCloseAt(date: string): number {
  return Date.parse(`${date}T${krxCloseTime(date)}:00+09:00`);
}
export function krxCloseReadyAt(date: string, cutoffMinutes = 16 * 60): number {
  return Math.max(krxCloseAt(date), Date.parse(`${date}T00:00:00+09:00`) + cutoffMinutes * 60_000);
}
export const KR_HOLIDAYS: Record<string, string> = {
  "2026-01-01": "신정",
  "2026-02-16": "설 연휴", "2026-02-17": "설날", "2026-02-18": "설 연휴",
  "2026-03-02": "삼일절 대체공휴일", "2026-05-01": "근로자의 날",
  "2026-05-05": "어린이날", "2026-05-25": "부처님오신날 대체공휴일",
  "2026-06-03": "지방선거", "2026-07-17": "제헌절", "2026-08-17": "광복절 대체공휴일",
  "2026-09-24": "추석 연휴", "2026-09-25": "추석",
  "2026-10-05": "개천절 대체공휴일", "2026-10-09": "한글날",
  "2026-12-25": "성탄절", "2026-12-31": "연말 휴장",
  // 2027년 월력요항: https://www.kasa.go.kr/bbs/BBSMSTR_000000000018/B000000003234Li6nD2.do?mno=sub01_03_03
  // KRX 휴장 규정: https://regulation.krx.co.kr/contents/RGL/03/03010100/RGL03010100T1.jsp
  "2027-01-01": "신정",
  "2027-02-08": "설 연휴", "2027-02-09": "설날 대체공휴일",
  "2027-03-01": "삼일절",
  "2027-05-03": "노동절 대체공휴일", "2027-05-05": "어린이날", "2027-05-13": "부처님오신날",
  "2027-07-19": "제헌절 대체공휴일", "2027-08-16": "광복절 대체공휴일",
  "2027-09-14": "추석 연휴", "2027-09-15": "추석", "2027-09-16": "추석 연휴",
  "2027-10-04": "개천절 대체공휴일", "2027-10-11": "한글날 대체공휴일",
  "2027-12-27": "성탄절 대체공휴일", "2027-12-31": "연말 휴장",
};
export const US_HOLIDAYS: Record<string, string> = {
  "2026-01-01": "New Year’s Day", "2026-01-19": "Martin Luther King Jr. Day",
  "2026-02-16": "Presidents Day", "2026-04-03": "Good Friday",
  "2026-05-25": "Memorial Day", "2026-06-19": "Juneteenth",
  "2026-07-03": "Independence Day (observed)", "2026-09-07": "Labor Day",
  "2026-11-26": "Thanksgiving", "2026-12-25": "Christmas Day",
  "2027-01-01": "New Year’s Day", "2027-01-18": "Martin Luther King Jr. Day",
  "2027-02-15": "Presidents Day", "2027-03-26": "Good Friday",
  "2027-05-31": "Memorial Day", "2027-06-18": "Juneteenth (observed)",
  "2027-07-05": "Independence Day (observed)", "2027-09-06": "Labor Day",
  "2027-11-25": "Thanksgiving", "2027-12-24": "Christmas Day (observed)",
};
// https://www.nyse.com/trade/hours-calendars
export const US_EARLY_CLOSE = new Set(["2026-11-27", "2026-12-24", "2027-11-26"]);
// Treasury publishes on Good Friday and skips federal holidays such as Columbus Day and Veterans Day.
// https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/
export const US_TREASURY_HOLIDAYS = new Set([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-05-25", "2026-06-19", "2026-07-03",
  "2026-09-07", "2026-10-12", "2026-11-11", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-05-31", "2027-06-18", "2027-07-05",
  "2027-09-06", "2027-10-11", "2027-11-11", "2027-11-25", "2027-12-24", "2027-12-31",
]);
// Do not infer exceptional opening hours before an exchange notice is verified.
export const KR_UNCONFIRMED: Record<string, string> = {
  "2026-01-02": "연초 개장 시간 확인 필요",
  "2026-11-19": "수능일 특별 운영시간 확인 필요",
  // KRX 2026년 연말 공시 안내의 다음 거래일.
  // https://kind.krx.co.kr/external/dst/notice/11637/%5B%ED%95%9C%EA%B5%AD%EA%B1%B0%EB%9E%98%EC%86%8C%5D%202026%EB%85%84%20%EC%98%AC%EB%B9%BC%EB%AF%B8%EA%B3%B5%EC%8B%9C%20%EC%95%88%EB%82%B4.pdf
  "2027-01-04": "연초 개장 시간 확인 필요",
  // 수능 시행일: https://www.moe.go.kr/boardCnts/viewRenew.do?boardID=294&boardSeq=103512&lev=0&m=020402&opType=N
  "2027-11-18": "수능일 특별 운영시간 확인 필요",
};
