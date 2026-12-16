import { timeText } from "@/lib/market/market-hours";
import { addDays, seoulDate, type MarketEvent } from "./calendar";

const companies: Readonly<Record<string, string>> = {
  AAPL: "애플", MSFT: "마이크로소프트", GOOGL: "알파벳", AMZN: "아마존", NVDA: "엔비디아",
  META: "메타", TSLA: "테슬라", AVGO: "브로드컴", MU: "마이크론", AMD: "AMD",
  ORCL: "오라클", ADBE: "어도비", NFLX: "넷플릭스", CRM: "세일즈포스", INTC: "인텔",
  QCOM: "퀄컴", PLTR: "팔란티어", ARM: "Arm", WMT: "월마트", COST: "코스트코",
  NKE: "나이키", JPM: "JP모건", GS: "골드만삭스", BAC: "뱅크오브아메리카", MS: "모건스탠리",
};
const koreanNames: Record<string, string> = {
  SPCX: "스페이스X", ANT: "앤트로픽", TSM: "TSMC", LLY: "일라이 릴리", "BRK/B": "버크셔 해서웨이",
  SKHY: "SK하이닉스", V: "비자", JNJ: "존슨앤드존슨", XOM: "엑슨모빌", MA: "마스터카드",
  ABBV: "애브비", CSCO: "시스코", KO: "코카콜라", PG: "P&G", CVX: "셰브론", PANW: "팔로알토 네트웍스",
  GE: "GE 에어로스페이스", MRK: "머크", HD: "홈디포", UNH: "유나이티드헬스", NVS: "노바티스",
  PM: "필립모리스", AZN: "아스트라제네카", TM: "도요타", SHEL: "셸", AMGN: "암젠",
  RY: "캐나다왕립은행", TMO: "써모피셔", CAT: "캐터필러", ANET: "아리스타", CRWD: "크라우드스트라이크",
  TXN: "텍사스 인스트루먼트", AMAT: "어플라이드 머티어리얼즈", LIN: "린데", DIS: "디즈니", WFC: "웰스파고",
  SHOP: "쇼피파이", LRCX: "램리서치", MUFG: "미쓰비시 UFJ", BABA: "알리바바", MCD: "맥도날드",
  VZ: "버라이즌", AXP: "아메리칸 익스프레스", GILD: "길리어드", PEP: "펩시코", KOF: "코카콜라 펨사",
  GEV: "GE 버노바", DELL: "델", WELL: "웰타워", ABT: "애보트", NVO: "노보 노디스크",
  APH: "암페놀", WMB: "윌리엄스", TTE: "토탈에너지스", C: "씨티그룹", TD: "토론토 도미니언",
  UNP: "유니언 퍼시픽", NEE: "넥스트에라 에너지", DE: "디어", TMUS: "T모바일", BLK: "블랙록",
  DHR: "다나허", ADI: "아날로그 디바이시스", SAN: "산탄데르", SCHW: "찰스슈왑", ACN: "액센츄어",
  BUD: "AB인베브", PFE: "화이자", T: "AT&T", TJX: "TJX", SONY: "소니",
  ASML: "ASML", IBM: "IBM", RTX: "RTX", SAP: "SAP", HSBC: "HSBC", KLAC: "KLA", BHP: "BHP",
};

type Listing = { symbol: string; name: string; marketCap: string };
export function rankedCompanies(rows: Listing[]) {
  const ranked = rows.filter(row => Number(row.marketCap) > 0 && row.symbol && row.name &&
    !["GOOG", "BRK/A"].includes(row.symbol) &&
    !/preferred|warrants?|\bnotes\b|\bzones\b|\betf\b|debentures/i.test(row.name))
    .sort((a, b) => Number(b.marketCap) - Number(a.marketCap)).slice(0, 100);
  if (ranked.length < 100) throw new Error("Nasdaq 시총 상위 100개 조회 실패");
  const names = ranked.map(({symbol, name}) => [symbol, koreanNames[symbol] ?? name.replace(/ Common Stock.*$/, "")]);
  return { ...Object.fromEntries(names), ...companies };
}

const nasdaqUrl = "https://www.nasdaq.com/market-activity/earnings";
const nasdaqDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric",
});

function earningsEvent(symbol: string, date: string, name = companies[symbol]) {
  return {
    id: `us-earnings-${symbol.toLowerCase()}-${date}`,
    category: "실적",
    country: "US",
    title: `${name} (${symbol}) 실적 발표`,
    date,
  } as const;
}

type NasdaqRow = { symbol?: string; time?: string; epsForecast?: string; eps?: string };
type NasdaqDay = { data?: { asOf?: string; rows?: NasdaqRow[] | null }; status?: { rCode?: number } };

export function parseNasdaqEarnings(payload: unknown, date: string, names = companies): MarketEvent[] {
  const response = payload as NasdaqDay | undefined;
  const expectedDate = nasdaqDate.format(new Date(`${date}T00:00:00Z`));
  if (response?.status?.rCode !== 200 || response.data?.asOf !== expectedDate ||
      (response.data.rows !== null && !Array.isArray(response.data.rows))) {
    throw new Error(`Nasdaq 실적 캘린더 ${date} 응답을 확인할 수 없습니다`);
  }

  const events: MarketEvent[] = [];
  for (const row of response.data.rows ?? []) {
    if (!row?.symbol || !Object.hasOwn(names, row.symbol)) continue;
    const afterHours = row.time === "time-after-hours";
    const preMarket = row.time === "time-pre-market";
    const forecast = epsValue(row.epsForecast);
    const actual = epsValue(row.eps);
    events.push({
      ...earningsEvent(row.symbol, afterHours ? addDays(date, 1) : date, names[row.symbol]),
      usDate: date,
      actual,
      dateThrough: afterHours || preMarket ? undefined : addDays(date, 1),
      time: null,
      tentative: !actual || (!afterHours && !preMarket),
      detail: actual ? "실적 발표 완료" : afterHours ? "미국 장 마감 후 예상" : preMarket ? "미국 장 시작 전 예상" : "미국 발표 시간대 미제공",
      source: `${nasdaqUrl}?date=${date}`,
      sourceName: "Nasdaq · Zacks",
      forecast,
      forecastSource: forecast ? `${nasdaqUrl}?date=${date}` : undefined,
    });
  }
  return events;
}

function epsValue(value?: string) {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().replace(/^\((\$.+)\)$/, "-$1");
  return /^-?\$-?\d+(?:\.\d+)?$/.test(normalized) ? normalized : undefined;
}

async function nasdaq(path: string) {
  const response = await fetch("https://api.nasdaq.com/api/" + path, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json, text/plain, */*", Origin: "https://www.nasdaq.com" },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Nasdaq HTTP ' + response.status);
  return response.json();
}

export function retainReports(events: MarketEvent[], previous: MarketEvent[], today: string) {
  const start = addDays(today, -6);
  const end = addDays(today, 27);
  const reports = new Map<string, MarketEvent>();
  // Nasdaq removes the session after publication. Reuse only the same US reporting day.
  for (const current of [...previous.filter(event => event.actual), ...events]) {
    const old = previous.find(event => event.title === current.title &&
      (event.usDate ?? event.source.split("?date=")[1]) === current.usDate);
    let event = current;
    if (current.dateThrough && old && !old.dateThrough) {
      event = { ...current, date: old.date, id: old.id, dateThrough: undefined, tentative: !current.actual,
        detail: current.actual ? "실적 발표 완료" : old.detail };
    }
    const key = event.id.split("-").slice(0, 3).join("-") + (event.usDate ?? event.date);
    if (reports.get(key)?.actual && !event.actual) continue;
    if ((event.dateThrough ?? event.date) >= start && event.date <= end) reports.set(key, event);
  }
  return [...reports.values()];
}

export async function collectUsEarnings(today: string, previous: MarketEvent[] = []): Promise<MarketEvent[]> {
  const screener = await nasdaq("screener/stocks?tableonly=true&limit=200&offset=0&download=true");
  const names = rankedCompanies(screener.data.rows);
  const events: MarketEvent[] = [];
  for (let offset = -7; offset <= 27; offset += 2) {
    const dates = [addDays(today, offset)];
    if (offset < 27) dates.push(addDays(today, offset + 1));
    const days = await Promise.all(dates.map(async date =>
      parseNasdaqEarnings(await nasdaq("calendar/earnings?date=" + date), date, names)));
    events.push(...days.flat());
  }
  return retainReports(events, previous, today);
}

// Company-issued notices. Local announcement timestamps include the stated UTC offset.
const reviewed: {
  symbol: string; release: string | null; call: string; quarter: string; source: string; sourceName: string;
}[] = [
  { symbol: "AVGO", release: null, call: "2026-12-09T14:00:00-08:00", quarter: "2026 회계연도 4분기 및 연간",
    source: "https://investors.broadcom.com/news-releases/news-release-details/broadcom-inc-announce-fourth-quarter-and-fiscal-year-2026", sourceName: "Broadcom IR" },
  { symbol: "ADBE", release: null, call: "2026-12-09T14:00:00-08:00", quarter: "2026 회계연도 4분기 및 연간",
    source: "https://www.businesswire.com/news/home/20261130782590/en/", sourceName: "Adobe 발표문" },
  { symbol: "COST", release: null, call: "2026-12-10T17:00:00-05:00", quarter: "2027 회계연도 1분기",
    source: "https://investor.costco.com/events-and-presentations/default.aspx", sourceName: "Costco IR" },
  { symbol: "ORCL", release: null, call: "2026-12-14T16:00:00-06:00", quarter: "2027 회계연도 2분기",
    source: "https://investor.oracle.com/investor-news/news-details/2026/Oracle-Sets-the-Date-for-its-Second-Quarter-Fiscal-Year-2027-Earnings-Announcement/default.aspx", sourceName: "Oracle IR" },
  { symbol: "MU", release: null, call: "2026-12-17T14:30:00-07:00", quarter: "2027 회계연도 1분기",
    source: "https://micron.gcs-web.com/news-releases/news-release-details/micron-technology-report-fiscal-first-quarter-results-december-7", sourceName: "Micron IR" },
  { symbol: "NKE", release: "2026-12-17T13:15:00-08:00", call: "2026-12-17T14:00:00-08:00", quarter: "2027 회계연도 2분기",
    source: "https://investors.nike.com/news-events/press-releases/detail/580/nike-inc-announces-second-quarter-fiscal-2027-earnings-and-conference-call", sourceName: "Nike IR" },
];

export function mergeUsEarnings(estimates: MarketEvent[], today: string): MarketEvent[] {
  // Suppress estimates near a confirmed report, including dates that lag past an already published release.
  const dayBefore = addDays(today, -28);
  const confirmed = reviewed.map<MarketEvent>(item => {
    const call = new Date(item.call);
    const release = item.release ? new Date(item.release) : null;
    const date = seoulDate(release ?? call);
    const base = earningsEvent(item.symbol, date);
    const estimate = estimates.find(event => event.title === base.title &&
      (event.usDate ? event.usDate === item.call.slice(0, 10) : event.id === base.id));
    const oracle = item.symbol === "ORCL" && date === "2026-12-15" && (today > date || !!estimate?.actual);
    return {
      ...base,
      time: release ? timeText(release.getTime()) : null,
      actual: oracle ? "$2.04" : estimate?.actual,
      detail: oracle ? "2027 회계연도 2분기 · 조정 EPS · 매출 221억 달러" :
        estimate?.actual ? item.quarter + " · 실적 발표 완료" : `${item.quarter} · ${release ? `약 ${timeText(release.getTime())} KST 발표 예정` : "미국 장 마감 후 발표 예정"} · 실적 설명회 ${timeText(call.getTime())} KST`,
      source: oracle ? "https://www.oracle.com/news/announcement/q2fy27-earnings-release-2026-12-14/" : item.source,
      sourceName: item.sourceName,
      forecast: oracle ? "$1.89" : estimate?.forecast,
      forecastSource: oracle ? "https://www.kiplinger.com/investing/stocks/17494/next-week-earnings-calendar-stocks" : estimate?.forecastSource,
      forecastLabel: oracle ? "Kiplinger" : "Nasdaq",
    };
  }).filter(event => event.date >= dayBefore);
  const remaining = estimates.filter(estimate => !confirmed.some(event =>
    estimate.title === event.title &&
    estimate.date >= addDays(event.date, -28) && estimate.date <= addDays(event.date, 28)));
  return [...confirmed, ...remaining].filter(event =>
    (event.dateThrough ?? event.date) >= (event.actual ? addDays(today, -6) : today) && event.date <= addDays(today, 27));
}
