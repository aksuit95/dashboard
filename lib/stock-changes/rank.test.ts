import { describe, expect, it } from "vitest";
import { rankStocks, type Signal, type Stock } from "./rank";

const date = "2026-12-04";
const stock = (code: string, close?: number, extra: Partial<Stock> = {}): Stock => ({
  code, name: code, market: "KOSPI", sector: "반도체", close, previous: 100, ...extra,
});
const signal = (group: Signal["group"], label: string, points = 12): Signal => ({
  group, label, points, detail: "", date, href: "/", direction: "neutral",
});

describe("stock change ranking", () => {
  it("finds relative weakness and strength without scoring a market-wide decline as an anomaly", () => {
    const peers = Array.from({ length: 6 }, (_, i) => stock(`00000${i}`, 95));
    const ranked = rankStocks([...peers, stock("000010", 99), stock("000020", 88)], date, new Map());
    expect(ranked.map(row => row.code).sort()).toEqual(["000010", "000020"]);
    expect(ranked.find(row => row.code === "000010")?.signals[0].label).toBe("상대 강세");
    expect(ranked.find(row => row.code === "000020")?.signals[0].label).toBe("상대 약세");
  });

  it("ranks independent company and flow signals above repeats from one category", () => {
    const rows = rankStocks([stock("000010", 100), stock("000020")], date, new Map([
      ["000010", [signal("flow", "외국인 확대"), signal("flow", "외국인 확대"), signal("flow", "기관 확대")]],
      ["000020", [signal("flow", "기관 확대"), signal("company", "새 공시"), signal("risk", "경보 표시", 0)]],
    ]));
    expect(rows.map(row => [row.code, row.score, row.groupCount, row.change])).toEqual([
      ["000020", 27, 2, null], ["000010", 15, 1, 0],
    ]);
    expect(rows[0].signals.map(item => item.label)).toContain("경보 표시");
  });

  it("withholds price signals when the prior basis is missing or a corporate action changed the reference", () => {
    const history = Array.from({ length: 252 }, () => 100);
    const referenceChanged = stock("000010", 110, { reference: 106, history });
    const missingClose = stock("000020", undefined, { history });
    const valid = stock("000030", 109, { reference: 100, history });
    expect(rankStocks([referenceChanged, missingClose, valid], date, new Map()).map(row => row.code)).toEqual(["000030"]);
  });

  it("only reports the longest new high and needs multiple turnover observations", () => {
    const history = Array.from({ length: 252 }, () => 100);
    const rows = rankStocks([
      stock("000010", 105, { history, turnover: 10e9, priorTurnovers: [1e9] }),
      stock("000020", 100, { turnover: 10e9, priorTurnovers: [2e9, 3e9] }),
    ], date, new Map());
    expect(rows.find(row => row.code === "000010")?.signals.map(item => item.label)).toEqual(["52주 종가 신고가"]);
    expect(rows.find(row => row.code === "000020")?.signals.map(item => item.label)).toEqual(["거래대금 확대"]);
  });
});
