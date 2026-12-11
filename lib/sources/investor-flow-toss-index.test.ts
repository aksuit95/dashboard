import { describe, expect, it, vi } from "vitest";
import type { AppDatabase } from "@/lib/db/client";
import type { InvestorBoard } from "./investor-flow";
import { collectInvestorToss } from "./investor-flow-toss";
import { loadTossMarketFlow } from "./toss-investor-flow";
import { fetchNaverKrxIndexCloseTurnover } from "./naver-market-live";

vi.mock("./toss-investor-flow", () => ({ loadTossMarketFlow: vi.fn(), loadTossInvestorFlows: vi.fn() }));
vi.mock("./naver-market-live", () => ({ fetchNaverKrxIndexCloseTurnover: vi.fn() }));
const db = { prepare: () => ({ all: () => [] }) } as unknown as AppDatabase;
const board = { asOf: "2026-11-04", quoteSource: "NAVER_KRX_CLOSE" } as InvestorBoard;
const points = ["2026-11-03", "2026-11-04"].map(date => ({ date, individual: 1, foreign: 2, institution: 3 }));
const prices = [{ date: "2026-11-03", value: 4000 }, { date: "2026-11-04", value: 4100 }];

describe("시장 수급 비교 지수", () => {
  it("aligns source KRX dates with all Toss sessions", async () => {
    vi.mocked(loadTossMarketFlow).mockResolvedValue({ market: "KOSPI", asOf: board.asOf, collectedAt: "2026-11-04T16:10:00+09:00", latestUpdatedAt: null, points });
    vi.mocked(fetchNaverKrxIndexCloseTurnover).mockResolvedValueOnce(5_000_000);
    const result = await collectInvestorToss(db, "kospi200", "index", { ...board, equity: { prices } } as InvestorBoard);
    expect(fetchNaverKrxIndexCloseTurnover).toHaveBeenCalledWith("KOSPI", board.asOf, 4100);
    expect(result).toMatchObject({ priceError: null, prices, turnoverError: null,
      turnover: [{ date: board.asOf, value: 5_000_000, source: "NAVER_KRX_CLOSE" }] });
  });
  it("keeps stored market turnover and index prices when the new turnover is unavailable", async () => {
    const previous = JSON.stringify({ asOf: "2026-11-03", points: points.slice(0, 1), turnover: [{ date: "2026-11-03", value: 3_000_000 }] });
    const savedDb = { prepare: () => ({ all: () => [{ toss: previous }] }) } as unknown as AppDatabase;
    vi.mocked(fetchNaverKrxIndexCloseTurnover).mockRejectedValueOnce(new Error("마감 거래대금 미확인"));
    const result = await collectInvestorToss(savedDb, "kospi200", "index", { ...board, equity: { prices } } as InvestorBoard);
    expect(result).toMatchObject({ priceError: null, prices, turnoverError: "마감 거래대금 미확인", turnover: JSON.parse(previous).turnover });
  });
  it("marks a missing index session as a price error instead of connecting across it", async () => {
    vi.mocked(loadTossMarketFlow).mockResolvedValue({ market: "KOSPI", asOf: board.asOf, collectedAt: "2026-11-04T16:10:00+09:00", latestUpdatedAt: null, points });
    const result = await collectInvestorToss(db, "kospi200", "index", { ...board, equity: { prices: prices.slice(1) } } as InvestorBoard);
    expect(result).toMatchObject({ priceError: expect.stringContaining("누락") });
  });
});
