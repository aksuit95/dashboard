import { describe, expect, it } from "vitest";
import type { MinerviniUniverse } from "@/config/minervini";
import type { SectorPublication } from "@/lib/sources/sector-publication";
import { sectorSnapshotVersion } from "@/lib/sources/sector-returns";
import type { readInvestorPublication } from "@/lib/sources/investor-flow-publication";
import { postCloseStatus } from "./post-close-status";

function sectorBoard(...dates: string[]): SectorPublication {
  const latestDate = dates.at(-1)!;
  const snapshots = (universe: MinerviniUniverse) => Object.fromEntries(dates.map(date => [date, {
    asOf: date,
    universe,
    version: sectorSnapshotVersion,
    priceBasis: "KRX_REGULAR_CLOSE" as const,
    fetchedAt: `${date}T16:02:00+09:00`,
    rows: [{ code: "005930", name: "삼성전자", marketCap: 100, tradable: true, industry: null, sector: "반도체" as const,
      price: 100, returns: { "1d": 0, "1w": null, "1m": null, "3m": null, "6m": null, "1y": null } }],
  }]));
  return { schemaVersion: 1, latestDate, publishedAt: `${latestDate}T16:02:00+09:00`, snapshots: {
    kospi200: snapshots("kospi200"), kosdaq150: snapshots("kosdaq150"),
  } };
}

type InvestorBoard = NonNullable<Awaited<ReturnType<typeof readInvestorPublication>>>;
function flowSnapshot(date: string, universe: MinerviniUniverse, amounts: (number | null)[] = [0, -1, 1], time = "16:01:00") {
  const updatedAt = `${date}T${time}+09:00`;
  return { as_of: date, universe, view: "index" as const, board: "{}", error: null, toss: JSON.stringify({
    market: universe === "kospi200" ? "KOSPI" : "KOSDAQ", asOf: date, collectedAt: updatedAt, latestUpdatedAt: updatedAt,
    points: [{ date, individual: amounts[0], foreign: amounts[1], institution: amounts[2] }],
  }) };
}

function at(date: string, time: string, sectors: SectorPublication | null, snapshots: InvestorBoard["snapshots"] = []) {
  return postCloseStatus(new Date(`${date}T${time}+09:00`), { sectors, flows: { version: 1, snapshots, runs: [] } });
}

describe("post-close publication status", () => {
  it("uses the last completed KRX date during the session and on a non-trading day", () => {
    for (const [date, time] of [["2026-12-07", "15:29:59"], ["2026-12-05", "18:10:00"]]) {
      const rows = at(date, time, sectorBoard("2026-12-04"), [flowSnapshot("2026-12-04", "kospi200"), flowSnapshot("2026-12-04", "kosdaq150")]);
      expect(rows.map(row => [row.status, row.expectedDate, row.publishedDate])).toEqual(Array(3).fill(["ready", "2026-12-04", "2026-12-04"]));
    }
  });

  it("keeps the previous publication dated and marks each missing expected source after its collection checkpoint", () => {
    const sectors = sectorBoard("2026-12-07");
    const snapshots = [flowSnapshot("2026-12-07", "kospi200"), flowSnapshot("2026-12-07", "kosdaq150")];
    expect(at("2026-12-08", "15:59:59", sectors, snapshots).map(row => row.status)).toEqual(["waiting", "waiting", "waiting"]);
    expect(at("2026-12-08", "16:05:00", sectors, snapshots).map(row => row.status)).toEqual(["waiting", "delayed", "delayed"]);
    const delayed = at("2026-12-08", "16:20:00", sectors, snapshots);
    expect(delayed.map(row => [row.status, row.expectedDate, row.publishedDate])).toEqual(Array(3).fill(["delayed", "2026-12-08", "2026-12-07"]));
  });

  it("reports a special session as missing only for the KRX 15:30 data", () => {
    const sectors = sectorBoard("2026-11-18", "2026-11-19");
    const flows = [flowSnapshot("2026-11-19", "kospi200", [0, -1, 1], "17:01:00"), flowSnapshot("2026-11-19", "kosdaq150", [0, -1, 1], "17:02:00")];
    const rows = at("2026-11-19", "17:07:00", sectors, flows);
    expect(rows[0]).toMatchObject({ status: "special-missing", expectedDate: "2026-11-19", publishedDate: "2026-11-18" });
    expect(rows.slice(1).map(row => [row.status, row.publishedDate])).toEqual(Array(2).fill(["ready", "2026-11-19"]));
  });

  it("identifies an unavailable daily comparison on the normal session after a special close", () => {
    const sectors = sectorBoard("2026-11-20");
    for (const snapshots of Object.values(sectors.snapshots)) snapshots["2026-11-20"].rows[0].returns["1d"] = null;
    const [sector] = at("2026-11-20", "16:25:00", sectors);
    expect(sector).toMatchObject({ status: "ready", publishedDate: "2026-11-20" });
    expect(sector.detail).toContain("2026-11-19의 KRX 15:30 종가가 없어 일간 비교는 결측");
  });

  it("requires both current sector universes and independently reports the complete market flow", () => {
    const sectors = sectorBoard("2026-12-07", "2026-12-08");
    sectors.snapshots.kosdaq150["2026-12-08"].rows[0].price = null;
    const flows = [flowSnapshot("2026-12-07", "kosdaq150"), flowSnapshot("2026-12-08", "kosdaq150", [0, null, 1]), flowSnapshot("2026-12-08", "kospi200")];
    const rows = at("2026-12-08", "16:25:00", sectors, flows);
    expect(rows[0]).toMatchObject({ status: "delayed", publishedDate: "2026-12-07" });
    expect(rows[1]).toMatchObject({ status: "ready", publishedDate: "2026-12-08", updatedAt: "2026-12-08T16:01:00+09:00", collectedAt: "2026-12-08T16:01:00+09:00" });
    expect(rows[2]).toMatchObject({ status: "delayed", expectedDate: "2026-12-08", publishedDate: "2026-12-07" });
  });

  it("does not treat an unconfirmed opening session as a regular date", () => {
    const rows = at("2027-01-04", "17:00:00", null);
    expect(rows.map(row => [row.status, row.expectedDate, row.publishedDate])).toEqual(Array(3).fill(["waiting", null, null]));
  });
});
