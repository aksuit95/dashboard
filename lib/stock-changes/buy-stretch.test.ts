import { expect, it } from "vitest";
import type { SectorPublication } from "@/lib/sources/sector-publication";
import { rankPublishedScoreChanges } from "./buy-stretch";
import type { RankedStock, Signal } from "./rank";
import { rankScoreChanges, type ScoreDay } from "./recommendations";

const date = "2026-12-08", prior = "2026-12-07";
const codes = ["000001", "000002", "000003", "000004", "000005", "000006", "000007", "000008"];
const sector = "반도체";
const priceMap: ScoreDay["prices"] = Object.fromEntries(codes.map((code, i) =>
  [code, [100, [113, 105, 120, 90, 103, 103, 103, 103][i]]]));

function candidate(i: number, points: number): RankedStock {
  const code = codes[i], close = priceMap[code][1];
  const signals = (["flow", "price"] as const).map((group): Signal => ({
    group, date, points, direction: close > 100 ? "up" : "down", label: group, detail: "", href: "/", scoreSource: group,
  }));
  return { code, name: code, market: "KOSPI", sector, close, rank: i + 1, score: 30, groupCount: 2,
    change: close - 100, benchmark: 0, signals };
}

const current: ScoreDay = { date, previous: prior, capturedAt: `${date}T20:00:00+09:00`, rows: [
  candidate(0, 15), candidate(1, 13), candidate(2, 14), candidate(3, 14),
], prices: priceMap, available: ["price"], coverage: { flow: codes, short: [] } };
const previous: ScoreDay = { ...current, date: prior, previous: "2026-12-04", rows: [],
  prices: Object.fromEntries(codes.map(code => [code, [100, 100]])) };

function publication(members = codes, fetchedAt = `${date}T17:00:00+09:00`): SectorPublication {
  const snapshot = { fetchedAt, rows: members.map(code => ({ code, sector })) };
  return { snapshots: { kospi200: { [date]: snapshot }, kosdaq150: {} } } as unknown as SectorPublication;
}

it("only reranks buys using the KRX price pairs and the same-sector peer median", () => {
  const ranked = rankPublishedScoreChanges(current, previous, publication());
  expect(ranked.buy.map(({ rank, stock }) => [rank, stock.code])).toEqual([[1, codes[1]], [2, codes[0]], [3, codes[2]]]);
  expect(ranked.buy[0].buyStretch).toBeUndefined();
  expect(ranked.buy[1].buyStretch?.sectorExcess).toBeCloseTo(10);
  expect(ranked.buy[1].buyStretch?.penalty).toBeCloseTo(7.5);
  expect(ranked.buy[2].buyStretch?.penalty).toBe(12);
  expect(ranked.sell).toEqual(rankScoreChanges(current, previous).sell);
});

it("skips the penalty when the peer group is too small or unavailable as of capture", () => {
  const baseline = rankScoreChanges(current, previous);
  expect(rankPublishedScoreChanges(current, previous, publication(codes.slice(0, 4)))).toEqual(baseline);
  expect(rankPublishedScoreChanges(current, previous, publication(codes, `${date}T20:01:00+09:00`))).toEqual(baseline);
});
