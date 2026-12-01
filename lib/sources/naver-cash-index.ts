import { krxCloseTime } from "@/config/market-calendar";
import type { IndexBar } from "./index-bars";
import { readNaverSectorJson } from "./naver-sector-data";

export const naverKrxIndexSource = "네이버 증권 · KRX 정규장 지수";
export const isKrxCashIndexSource = (source: unknown) => source === "KRX 정보데이터시스템" || source === naverKrxIndexSource;

type Market = "KOSPI" | "KOSDAQ";
type Row = { localTradedAt?: string; closePrice?: string };
const number = (value: unknown) => Number(String(value ?? "").replaceAll(",", ""));

export function parseNaverCashChart(xml: string, market: Market): IndexBar[] {
  if (!xml.includes('symbol="' + market + '"') || !xml.includes('timeframe="day"')) {
    throw new Error("네이버 KRX 현물 지수 차트 확인 실패");
  }
  const rows: IndexBar[] = [];
  for (const input of xml.matchAll(/<item data="([^"]+)"\s*\/>/g)) {
    const [stamp, ...fields] = input[1].split("|");
    const date = stamp.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
    const [open, high, low, close, lots] = fields.map(number);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        fields.length !== 5 || ![open, high, low, close].every(n => Number.isFinite(n) && n > 0) ||
        low > Math.min(open, close) || high < Math.max(open, close) || !Number.isSafeInteger(lots) || lots < 0 ||
        (rows.length && rows.at(-1)!.date >= date)) throw new Error("네이버 지수 일봉 형식 오류");
    rows.push({ date, open, high, low, close, volume: lots * 1000, volumePrecision: 1000 });
  }
  return rows;
}

export async function fetchNaverCashIndex(market: Market, from: string, through: string, fetchImpl: typeof fetch = fetch) {
  const endpoint = "index/" + market;
  const url = "https://fchart.stock.naver.com/sise.nhn?symbol=" + market + "&timeframe=day&count=320&requestType=0";
  const [info, latest, chartResponse] = await Promise.all([
    readNaverSectorJson(endpoint + "/basic", fetchImpl) as Promise<{
      itemCode?: string; stockEndType?: string; marketStatus?: string; localTradedAt?: string; closePrice?: string;
      stockExchangeType?: { code?: string; zoneId?: string; endTime?: string };
    }>,
    readNaverSectorJson(endpoint + "/price?pageSize=60&page=1", fetchImpl) as Promise<Row[]>,
    fetchImpl(url, { cache: "no-store", headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(15_000) }),
  ]);
  const stamp = info?.localTradedAt;
  const recent = typeof stamp === "string" && stamp.endsWith("+09:00") && Number.isFinite(Date.parse(stamp)) ? stamp.slice(0, 10) : "";
  if (!chartResponse.ok || info?.itemCode !== market || info.stockEndType !== "index" ||
      info.stockExchangeType?.code !== (market === "KOSPI" ? "KS" : "KQ") || info.stockExchangeType.zoneId !== "Asia/Seoul" ||
      info.stockExchangeType.endTime !== "1530" || recent < through || !Array.isArray(latest)) {
    throw new Error(through + " " + market + " 네이버 KRX 지수 응답 오류");
  }
  const rows = parseNaverCashChart(await chartResponse.text(), market).filter(row => row.date >= from && row.date <= through);
  const close = rows.at(-1);
  const daily = latest.find(row => row.localTradedAt === through);
  if (close?.date !== through || close.close !== number(daily?.closePrice) ||
      (recent === through && (info.marketStatus !== "CLOSE" || close.close !== number(info.closePrice) ||
        !(Date.parse(stamp!) >= Date.parse(through + "T" + krxCloseTime(through) + ":00+09:00"))))) {
    throw new Error(through + " " + market + " 네이버 KRX 정규장 종가 대조 실패");
  }
  return rows;
}
