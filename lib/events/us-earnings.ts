import { timeText } from "@/lib/market/market-hours";
import { addDays, seoulDate, upcomingEvents, type MarketEvent } from "./calendar";

const companies: Readonly<Record<string, string>> = {
  AAPL: "애플", MSFT: "마이크로소프트", GOOGL: "알파벳", AMZN: "아마존", NVDA: "엔비디아",
  META: "메타", TSLA: "테슬라", AVGO: "브로드컴", MU: "마이크론", AMD: "AMD",
  ORCL: "오라클", ADBE: "어도비", NFLX: "넷플릭스", CRM: "세일즈포스", INTC: "인텔",
  QCOM: "퀄컴", PLTR: "팔란티어", ARM: "Arm", WMT: "월마트", COST: "코스트코",
  NKE: "나이키", JPM: "JP모건", GS: "골드만삭스", BAC: "뱅크오브아메리카", MS: "모건스탠리",
};
const nasdaqUrl = "https://www.nasdaq.com/market-activity/earnings";
const nasdaqDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric",
});

function earningsEvent(symbol: string, date: string) {
  return {
    id: `us-earnings-${symbol.toLowerCase()}-${date}`,
    category: "실적",
    country: "US",
    title: `${companies[symbol]} (${symbol}) 실적 발표`,
    date,
  } as const;
}

type NasdaqRow = { symbol?: string; time?: string; epsForecast?: string };
type NasdaqDay = { data?: { asOf?: string; rows?: NasdaqRow[] | null }; status?: { rCode?: number } };

export function parseNasdaqEarnings(payload: unknown, date: string): MarketEvent[] {
  const response = payload as NasdaqDay | undefined;
  const expectedDate = nasdaqDate.format(new Date(`${date}T00:00:00Z`));
  if (response?.status?.rCode !== 200 || response.data?.asOf !== expectedDate ||
      (response.data.rows !== null && !Array.isArray(response.data.rows))) {
    throw new Error(`Nasdaq 실적 캘린더 ${date} 응답을 확인할 수 없습니다`);
  }

  const events: MarketEvent[] = [];
  for (const row of response.data.rows ?? []) {
    if (!row?.symbol || !Object.hasOwn(companies, row.symbol)) continue;
    const afterHours = row.time === "time-after-hours";
    const preMarket = row.time === "time-pre-market";
    const forecast = typeof row.epsForecast === "string" && /^-?\$-?\d+(?:\.\d+)?$/.test(row.epsForecast)
      ? row.epsForecast : undefined;
    events.push({
      ...earningsEvent(row.symbol, afterHours ? addDays(date, 1) : date),
      dateThrough: afterHours || preMarket ? undefined : addDays(date, 1),
      time: null,
      tentative: true,
      detail: afterHours ? "미국 장 마감 후 예상" : preMarket ? "미국 장 시작 전 예상" : "미국 발표 시간대 미제공",
      source: `${nasdaqUrl}?date=${date}`,
      sourceName: "Nasdaq · Zacks",
      forecast,
      forecastSource: forecast ? `${nasdaqUrl}?date=${date}` : undefined,
    });
  }
  return events;
}

async function fetchNasdaqDay(date: string): Promise<MarketEvent[]> {
  const response = await fetch(`https://api.nasdaq.com/api/calendar/earnings?date=${date}`, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json, text/plain, */*", Origin: "https://www.nasdaq.com" },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Nasdaq 실적 캘린더 ${date}: HTTP ${response.status}`);
  return parseNasdaqEarnings(await response.json(), date);
}

export async function collectUsEarnings(today: string): Promise<MarketEvent[]> {
  // US after-hours from the previous US date can fall on the first KST day.
  const events: MarketEvent[] = [];
  for (let offset = -1; offset <= 27; offset += 2) {
    const dates = [addDays(today, offset)];
    if (offset < 27) dates.push(addDays(today, offset + 1));
    events.push(...(await Promise.all(dates.map(fetchNasdaqDay))).flat());
  }
  return [...new Map(upcomingEvents(today, events).map(event => [event.id, event])).values()];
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
  const confirmed = reviewed.map(item => {
    const call = new Date(item.call);
    const release = item.release ? new Date(item.release) : null;
    const date = seoulDate(release ?? call);
    const base = earningsEvent(item.symbol, date);
    const estimate = estimates.find(event => event.id === base.id);
    return {
      ...base,
      time: release ? timeText(release.getTime()) : null,
      detail: `${item.quarter} · ${release ? `약 ${timeText(release.getTime())} KST 발표 예정` : "미국 장 마감 후 발표 예정"} · 실적 설명회 ${timeText(call.getTime())} KST`,
      source: item.source,
      sourceName: item.sourceName,
      forecast: estimate?.forecast,
      forecastSource: estimate?.forecastSource,
    };
  }).filter(event => event.date >= dayBefore);
  const remaining = estimates.filter(estimate => !confirmed.some(event =>
    estimate.title === event.title &&
    estimate.date >= addDays(event.date, -28) && estimate.date <= addDays(event.date, 28)));
  return upcomingEvents(today, [...confirmed, ...remaining]);
}
