import { describe, expect, it } from "vitest";
import type { ValuationMarketCaps } from "@/lib/valuation/market-caps";
import { calculateAdr, listStocksFromVerifiedMarketCaps, listStocksOnce, mergeAdrHistory } from "./adr-naver";
describe("네이버 ADR 계산", () => {
  it("20거래일 상승과 하락의 합을 사용하고 결측은 제외한다", () => {
    const dates = Array.from({length: 22}, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
    const rising = dates.map((date, i) => ({ date, close: 100 + i }));
    const falling = dates.map((date, i) => ({ date, close: 200 - i }));
    const missing = dates.map((date, i) => ({ date, close: i === 10 ? null : 100 + i }));
    const result = calculateAdr(dates, [rising, falling, missing]);
    expect(result[18].value).toBeNull();
    expect(result[19].value).toBe(190);
    expect(result[19]).toMatchObject({advancers: 2, decliners: 1});
  });
  it("겹치는 이력은 5년까지 누적하고 공백이 있으면 이전 이력을 합치지 않는다", () => {
    const day = (date:string) => ({date,advancers:1,decliners:1,unchanged:0,value:100});
    const old = [day("2020-01-01"),day("2022-01-01"),day("2025-01-01")];
    const updated = [day("2025-01-01"),day("2026-01-01")];
    expect(mergeAdrHistory(old,updated,"2026-01-01").map(x=>x.date)).toEqual(["2022-01-01","2025-01-01","2026-01-01"]);
    expect(mergeAdrHistory(old,[day("2026-01-01")],"2026-01-01").map(x=>x.date)).toEqual(["2026-01-01"]);
    expect(mergeAdrHistory(old,[{...day("2025-01-01"),value:null},day("2026-01-01")],"2026-01-01").find(x=>x.date === "2025-01-01")?.value).toBe(100);
  });
  it("시장 목록의 페이지 누락이나 중복을 허용하지 않는다", async () => {
    const response = (duplicate: boolean) => (async (input: RequestInfo | URL) => {
      const page = Number(new URL(String(input)).searchParams.get("page"));
      const stocks = Array.from({length:100},(_,i) => ({stockEndType:"stock",itemCode:String(duplicate && page===4 && i===0 ? 1 : (page-1)*100+i+1).padStart(6,"0"),stockExchangeType:{name:"KOSPI"},tradableStatus:"tradable"}));
      return Response.json({stocks,totalCount:600});
    }) as typeof fetch;
    expect(await listStocksOnce("KOSPI",response(false))).toHaveLength(600);
    await expect(listStocksOnce("KOSPI",response(true))).rejects.toThrow("중복");
  });
  it("검증한 기준일의 종목별 거래 상태를 확인하고 정지·미확인 종목을 제외한다", async () => {
    const asOf = "2026-12-10";
    const codes = Array.from({ length: 502 }, (_, index) => String(index + 1).padStart(6, "0"));
    const values = Object.fromEntries(codes.map(code => [code, 1000]));
    const snapshot: ValuationMarketCaps = {
      version: 1, source: "KRX_WEB_VERIFIED", asOf, fetchedAt: "2026-12-10T07:10:00Z",
      exchange: "KRX", priceBasis: "KRX_REGULAR_CLOSE", priceTime: "15:30 KST", values, closes: values,
      securities: Object.fromEntries(codes.map(code => [code, { name: code, market: "KOSPI" }])),
    };
    const response = (missing: number) => (async (input: RequestInfo | URL) => {
      const requested = new URL(String(input)).searchParams.get("domesticKrxCodes")?.split(",");
      return Response.json({ domesticKrx: Object.fromEntries(requested!.filter(code => +code > missing).map(code => [
        code, { itemCode: code, stockEndType: "stock", stockExchangeType: "KOSPI", currencyType: "KRW",
          tradableStatus: code === "000502" ? "halt" : "tradable" },
      ])) });
    }) as typeof fetch;
    await expect(listStocksFromVerifiedMarketCaps("KOSPI", asOf, snapshot, response(1))).resolves.toEqual(codes.slice(1, -1));
    await expect(listStocksFromVerifiedMarketCaps("KOSPI", asOf, snapshot, response(6))).rejects.toThrow("거래 상태 확인 부족");
    await expect(listStocksFromVerifiedMarketCaps("KOSPI", "2026-12-09", snapshot, response(0))).rejects.toThrow("KRX 웹 종목 목록 없음");
  });
});
