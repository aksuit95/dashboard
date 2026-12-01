import { krxCloseTime } from "@/config/market-calendar";

type Market = "KOSPI" | "KOSDAQ";
type MarketRow = {
  itemCode?: unknown;
  stockName?: unknown;
  stockEndType?: unknown;
  marketStatus?: unknown;
  stockExchangeType?: { name?: unknown; code?: unknown; zoneId?: unknown };
  localTradedAt?: unknown;
  marketValueRaw?: unknown;
  closePriceRaw?: unknown;
};

export async function readNaverSectorJson(endpoint: string, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  const response = await fetchImpl("https://m.stock.naver.com/api/" + endpoint, {
    cache: "no-store", headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("네이버 섹터 데이터 HTTP " + response.status);
  return response.json();
}

function positiveInteger(value: unknown): number {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number > 0 ? number : NaN;
}

export function naverRegularMarketCap(row: MarketRow, market: Market, date: string, regularClose: number) {
  const exchange = row.stockExchangeType;
  if (row.stockEndType !== "stock" || row.marketStatus !== "CLOSE" || exchange?.name !== market ||
      exchange.code !== (market === "KOSPI" ? "KS" : "KQ") || exchange.zoneId !== "Asia/Seoul" ||
      typeof row.localTradedAt !== "string" || !row.localTradedAt.startsWith(date + "T") ||
      !row.localTradedAt.endsWith("+09:00") ||
      !(Date.parse(row.localTradedAt) >= Date.parse(date + "T" + krxCloseTime(date) + ":00+09:00"))) return null;

  // Both raw fields use the same quote. Divide exactly to recover listed shares,
  // then use the verified KRX close because the quoted price can include after-hours trading.
  const shares = positiveInteger(row.marketValueRaw) / positiveInteger(row.closePriceRaw);
  const cap = shares * regularClose;
  return Number.isSafeInteger(shares) && shares > 0 && Number.isSafeInteger(regularClose) && regularClose > 0 &&
    Number.isSafeInteger(cap) ? { close: regularClose, cap } : null;
}

export async function* readNaverMarketPages(market: Market, fetchImpl: typeof fetch = fetch) {
  const pageSize = 100;
  for (let page = 1; ; page++) {
    const data = await readNaverSectorJson(
      "stocks/marketValue/" + market + "?page=" + page + "&pageSize=" + pageSize, fetchImpl,
    ) as { stocks?: MarketRow[]; page?: number; pageSize?: number; totalCount?: number; stockListCategoryType?: string };
    if (data?.page !== page || data.pageSize !== pageSize || data.stockListCategoryType !== market ||
        !Array.isArray(data.stocks) || typeof data.totalCount !== "number" || !Number.isSafeInteger(data.totalCount) || data.totalCount <= 0 ||
        data.stocks.length !== Math.min(pageSize, data.totalCount - (page - 1) * pageSize)) {
      throw new Error("네이버 시총 목록 형식 오류 · " + market);
    }
    yield data.stocks;
    if (page * pageSize >= data.totalCount) return;
  }
}

export async function collectNaverSectorCaps(
  market: Market, date: string, rows: { code: string; price: number | null }[], fetchImpl: typeof fetch = fetch,
): Promise<Record<string, { close: number; cap: number }>> {
  const pending = new Map(rows.flatMap(({ code, price }) => price != null ? [[code, price] as const] : []));
  const caps: Record<string, { close: number; cap: number }> = {};
  for await (const rows of readNaverMarketPages(market, fetchImpl)) {
    for (const row of rows) {
      if (typeof row.itemCode !== "string") continue;
      const close = pending.get(row.itemCode);
      if (close == null) continue;
      const cap = naverRegularMarketCap(row, market, date, close);
      if (!cap) continue;
      caps[row.itemCode] = cap;
      pending.delete(row.itemCode);
    }
    if (!pending.size) break;
  }
  return caps;
}
