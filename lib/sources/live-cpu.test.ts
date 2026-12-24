import { expect, it, vi } from "vitest";
import { createStockMinuteParser } from "./naver-market-live";
import { GET } from "@/app/api/futures/board/route";
import { loadMarketBoard, loadMarketLiveGlobalQuotes } from "./futures-board";

vi.mock("./futures-board", () => ({
  loadMarketLiveGlobalQuotes: vi.fn(async () => []),
  loadMarketBoard: vi.fn(async () => ({ futures: [] })),
}));

it("같은 해외 시세 요청만 진행 중에 공유하고 완료와 실패 직후에는 재조회한다", async () => {
  const brief = () => GET(new Request("https://example.org/api/futures/board?view=market-live"));
  const full = () => GET(new Request("https://example.org/api/futures/board"));
  const responses = await Promise.all([brief(), brief(), full()]);
  expect(await Promise.all(responses.map(r => r.json()))).toEqual([[], [], { futures: [] }]);
  expect(loadMarketLiveGlobalQuotes).toHaveBeenCalledTimes(1);
  expect(loadMarketBoard).toHaveBeenCalledTimes(1);
  vi.mocked(loadMarketLiveGlobalQuotes).mockRejectedValueOnce(new Error("offline"));
  expect((await brief()).status).toBe(500);
  expect((await brief()).status).toBe(200);
  expect(loadMarketLiveGlobalQuotes).toHaveBeenCalledTimes(3);
});

it("분봉은 완료분과 15:30 마감 체결만 허용하며 종목별·수집 시각별로 격리한다", () => {
  const date = "2026-12-23";
  const at = (time: string) => Date.parse(date + "T" + time + "+09:00");
  const session = { date, openAt: at("09:00"), closeAt: at("15:30"), now: at("15:29:57") };
  const chart = { priceInfos: ["20261222152800","20261223085900","20261223152800","20261223152801",
    "20261223152900","20261223153000","20261223200000"].map((localDateTime, i) => ({ localDateTime, currentPrice: 100+i })) };
  const parse = createStockMinuteParser(session);
  expect([...parse(chart)]).toEqual([[at("15:28"), 102]]);
  expect(parse({ priceInfos: [] }).size).toBe(0);
  const close = createStockMinuteParser({ ...session, now: session.closeAt });
  expect([...close(chart)]).toEqual([[at("15:28"), 102],[at("15:29"), 104],[at("15:30"), 105]]);
});
