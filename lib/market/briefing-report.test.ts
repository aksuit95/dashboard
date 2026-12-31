import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fetchNaverCashIndex } from "@/lib/sources/naver-cash-index";
import { buildBriefing } from "./briefing-report";
import { fillMissingBriefingData } from "./briefing-generation";

vi.mock("@/lib/sources/naver-cash-index", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/sources/naver-cash-index")>(),
  fetchNaverCashIndex: vi.fn(),
}));

async function withPublishedIndex(asOf: string, test: (root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "briefing-index-"));
  const dir = path.join(root, "public", "data", "market-indicators-live");
  try {
    await fs.mkdir(dir, { recursive: true });
    for (const id of ["kospi", "kosdaq"]) {
      await fs.writeFile(path.join(dir, id + ".json"), JSON.stringify([{ date: asOf, value: 100 }]));
      await fs.writeFile(path.join(dir, id + ".meta.json"), JSON.stringify({
        asOf, status: "ok", source: "KRX 정보데이터시스템", basis: "KRX 정규장 15:30 KST", fetchedAt: asOf + "T08:00:00Z",
      }));
    }
    vi.mocked(fetchNaverCashIndex).mockReset();
    await test(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

describe("briefing index closes", () => {
  it("fills late derivative values once without replacing published values", async () => {
    await withPublishedIndex("2026-11-20", async root => {
      vi.mocked(fetchNaverCashIndex).mockResolvedValue([]);
      const saved = await buildBriefing("daily", "2026-11-20", root, new Date("2026-11-20T17:30:00+09:00"));
      const current = structuredClone(saved);
      current.createdAt = "2026-11-20T19:00:00+09:00";
      Object.assign(current.derivatives[0], { value: "41.49p", collectedAt: current.createdAt });
      const repaired = fillMissingBriefingData(saved, current)!;
      expect(repaired.derivatives[0].value).toBe("41.49p");
      expect(repaired.indices).toEqual(saved.indices);
      const revised = structuredClone(current);
      revised.derivatives[0].value = "43.00p";
      expect(fillMissingBriefingData(repaired, revised)).toBeNull();
      revised.derivatives[0].basis = "2026-11-23";
      expect(fillMissingBriefingData(saved, revised)).toBeNull();
    });
  });

  it("keeps the verified comparison close and queries only the missing trading date", async () => {
    await withPublishedIndex("2026-11-20", async root => {
      vi.mocked(fetchNaverCashIndex).mockImplementation(async market => market === "KOSPI"
        ? [{ date: "2026-11-23", open: 100, high: 120, low: 95, close: 118.5, volume: 1000, volumePrecision: 1000 }]
        : [{ date: "2026-11-21", open: 100, high: 120, low: 95, close: 120, volume: 1000, volumePrecision: 1000 }]);
      const report = await buildBriefing("daily", "2026-11-23", root, new Date("2026-11-24T08:00:00+09:00"));
      expect(report.indices[0]).toMatchObject({ close: 118.5, change: 18.5, error: null });
      expect(report.indices[1]).toMatchObject({ close: null, error: expect.stringContaining("2026-11-23") });
      expect(fetchNaverCashIndex).toHaveBeenCalledTimes(2);
      expect(fetchNaverCashIndex).toHaveBeenCalledWith("KOSPI", "2026-11-23", "2026-11-23");
      expect(fetchNaverCashIndex).toHaveBeenCalledWith("KOSDAQ", "2026-11-23", "2026-11-23");
    });
  });

  it("calculates the briefing index change with the verified 16:30 regular close", async () => {
    await withPublishedIndex("2026-11-18", async root => {
      vi.mocked(fetchNaverCashIndex).mockResolvedValue([{ date: "2026-11-19", open: 100, high: 110, low: 99, close: 105, volume: 1000 }]);
      const report = await buildBriefing("daily", "2026-11-19", root, new Date("2026-11-19T17:00:00+09:00"));
      for (const index of report.indices) {
        expect(index).toMatchObject({ close: 105, change: 5, error: null });
        expect(index.percent).toBeCloseTo(5);
      }
      vi.mocked(fetchNaverCashIndex).mockResolvedValue([]);
      const missing = await buildBriefing("daily", "2026-11-19", root, new Date("2026-11-19T17:00:00+09:00"));
      expect(missing.indices.every(index => index.error?.includes("16:30"))).toBe(true);
    });
  });

  it("uses the dashboard breadth publication only for the report date and after it was collected", async () => {
    await withPublishedIndex("2026-11-20", async root => {
      const directory = path.join(root, "data", "index-technical");
      const metrics = { above: 8, eligible: 10, high: 2, low: 1, eligible52w: 10 };
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, "breadth.json"), JSON.stringify({
        version: 1, exchange: "KRX", priceBasis: "KRX_REGULAR_CLOSE_1530", source: "KRX_OPEN_API",
        asOf: "2026-11-23", fetchedAt: "2026-11-24T00:00:00Z", markets: { KOSPI: metrics, KOSDAQ: metrics },
      }));
      vi.mocked(fetchNaverCashIndex).mockResolvedValue([]);
      const beforePublication = await buildBriefing("daily", "2026-11-23", root, new Date("2026-11-23T10:00:00Z"));
      const afterPublication = await buildBriefing("daily", "2026-11-23", root, new Date("2026-11-24T01:00:00Z"));
      const anotherDay = await buildBriefing("daily", "2026-11-24", root, new Date("2026-11-25T00:00:00Z"));
      expect(beforePublication.breadth).toBeNull();
      expect(afterPublication.breadth?.asOf).toBe("2026-11-23");
      expect(afterPublication.closingInsights.some(item => item.lines.some(line => line.includes("80.0%")))).toBe(true);
      expect(anotherDay.breadth).toBeNull();
    });
  });
});
