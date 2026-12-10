import { describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { loadDisparityIndicators } from "./disparity-indicators";

vi.mock("node:fs/promises", () => ({ readFile: vi.fn() }));
const dates = Array.from({ length: 60 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), value: 100 }));

describe("disparity publications", () => {
  it("includes the verified CSAT regular close in both moving averages and the complete chart", async () => {
    const points = Array.from({ length: 100 }, (_, i) => ({ date: new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10), value: 100 }));
    points.find(point => point.date === "2026-11-19")!.value = 200;
    const last = points.at(-1)!.date;
    vi.mocked(readFile).mockImplementation(async file => {
      const name = String(file), kr = name.includes("kospi") || name.includes("kosdaq");
      if (!name.endsWith(".meta.json")) return JSON.stringify(points) as never;
      return JSON.stringify({ status: "ok", source: kr ? "KRX 정보데이터시스템" : name.includes("nasdaq") ? "Yahoo Finance ^IXIC" : "Yahoo Finance ^GSPC", basis: kr ? "KRX 정규장 15:30 KST" : "미국 정규장 종가 · 뉴욕 거래일 (ET)", asOf: last, fetchedAt: `${last}T08:00:00Z` }) as never;
    });
    const result = await loadDisparityIndicators(new Date("2026-12-10T12:00:00+09:00"));
    for (const market of result.slice(0, 2)) {
      expect(market).toMatchObject({ error: false, asOf: last, warning: null });
      expect(market.latest25).toBeCloseTo(100 / 104 * 100);
      expect(market.latest50).toBeCloseTo(100 / 102 * 100);
      expect(market.basis).toContain("수능일 16:30");
      expect(market.series50.at(-1)?.date).toBe(last);
      expect(market.series50.some(point => point.date === "2026-11-19")).toBe(true);
      expect(market.series50).toHaveLength(51);
    }
    expect(result[2].latest50).toBeCloseTo(100 / 102 * 100);
  });
  it("calculates all four series and rejects an incorrect Korean price basis", async () => {
    vi.mocked(readFile).mockImplementation(async file => {
      const name = String(file);
      if (!name.endsWith(".meta.json")) return JSON.stringify(dates) as never;
      const kr = name.includes("kospi") || name.includes("kosdaq");
      return JSON.stringify({ status: "ok", source: kr ? "KRX 정보데이터시스템" : name.includes("nasdaq") ? "Yahoo Finance ^IXIC" : "Yahoo Finance ^GSPC", basis: name.includes("kospi") ? "통합 종가" : kr ? "KRX 정규장 15:30 KST" : "미국 정규장 종가 · 뉴욕 거래일 (ET)", asOf: dates.at(-1)?.date, fetchedAt: dates.at(-1)?.date + "T08:00:00Z" }) as never;
    });
    const result = await loadDisparityIndicators();
    expect(result[0]).toMatchObject({ error: true, latest50: null, series50: [] });
    for (const item of result.slice(1)) {
      expect(item).toMatchObject({ error: false, latest25: 100, latest50: 100, asOf: dates.at(-1)?.date });
      expect(item.series50).toHaveLength(11);
    }
  });

  it("keeps the last validated US series when post-close data is delayed", async () => {
    vi.mocked(readFile).mockImplementation(async file => {
      const name = String(file);
      if (!name.endsWith(".meta.json")) return JSON.stringify(dates) as never;
      return JSON.stringify({
        status: "error", source: name.includes("nasdaq") ? "Yahoo Finance ^IXIC" : "Yahoo Finance ^GSPC",
        basis: "미국 정규장 종가 · 뉴욕 거래일 (ET)", asOf: dates.at(-1)?.date,
      }) as never;
    });
    const result = await loadDisparityIndicators(new Date("2026-12-01T08:00:00+09:00"));
    expect(result[2]).toMatchObject({ error: false, latest50: 100, asOf: dates.at(-1)?.date });
    expect(result[2].warning).toContain("2026-11-30 종가 갱신 지연");
  });

  it("waits until the 08:00 KST refresh before expecting a new US close", async () => {
    const points = [...dates.slice(0, -1), { date: "2026-11-27", value: 100 }];
    vi.mocked(readFile).mockImplementation(async file => {
      const name = String(file);
      if (!name.endsWith(".meta.json")) return JSON.stringify(points) as never;
      return JSON.stringify({
        status: "ok", source: name.includes("nasdaq") ? "Yahoo Finance ^IXIC" : "Yahoo Finance ^GSPC",
        basis: "미국 정규장 종가 · 뉴욕 거래일 (ET)", asOf: "2026-11-27",
      }) as never;
    });
    const before = await loadDisparityIndicators(new Date("2026-12-01T07:59:59+09:00"));
    const after = await loadDisparityIndicators(new Date("2026-12-01T08:00:00+09:00"));
    expect(before[2].warning).toBeNull();
    expect(after[2].warning).toContain("2026-11-30 종가 갱신 대기");
  });
});
