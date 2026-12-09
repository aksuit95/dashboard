import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RecommendationHistory } from "./recommendation-history";
import { listVerifiedPublications, publicationFromHistory, saveVerifiedPublication, verifiedPublicationDirectory, verifiedVercelTimes } from "./verified-publication";

const sha = "1".repeat(40);
const lateSha = "2".repeat(40);
const target = "https://vercel.com/aksuit95/dashboard/98zzcPVpFK9TUPPPnjq2e4C9fp1E";
const verified = "2026-12-09T11:45:00.000Z";
const revised = "2026-12-09T12:30:00.000Z";
const day: RecommendationHistory = {
  version: 1, exchange: "KRX", priceTime: "15:30 KST", date: "2026-12-09", previous: "2026-12-08",
  capturedAt: "2026-12-09T19:00:00+09:00", savedAt: "2026-12-09T19:40:00+09:00",
  reconstructed: false, verificationVersion: 1, streakAvailable: false, compared: 25,
  recommendations: {
    buy: [{ rank: 1, side: "buy", score: 18, previousScore: 0, scoreChange: 18, supportCount: 2,
      stock: { code: "005930", name: "삼성전자", market: "KOSPI", close: 100000, change: 2 }, reasons: [] }],
    sell: [],
  },
};

describe("verified radar publication", () => {
  it("accepts only successful statuses by the Vercel integration for this project", () => {
    const status = { context: "Vercel", state: "success", description: "Deployment has completed", creator: { id: 35613825 }, target_url: target, created_at: verified };
    expect(verifiedVercelTimes([
      { ...status, created_at: revised }, status,
      { ...status, state: "pending", created_at: "2026-12-09T11:01:00Z" },
      { ...status, creator: { id: 1 }, created_at: "2026-12-09T11:02:00Z" },
      { ...status, target_url: "https://vercel.com/aksuit95/other/abc", created_at: "2026-12-09T11:03:00Z" },
      { ...status, context: "Vercel - preview", created_at: "2026-12-09T11:04:00Z" },
      { ...status, description: "Deployment has been canceled", created_at: "2026-12-09T11:05:00Z" },
      { ...status, created_at: "2026-12-09" },
    ])).toEqual([verified, revised]);
  });

  it("copies the exact eligible shortlist and ignores an older deployment, reconstruction, or legacy revision", () => {
    expect(publicationFromHistory(day, "1", sha, ["2026-12-09T10:30:00Z", verified, revised])).toEqual({
      version: 1, period: "1", date: "2026-12-09", publishedAt: verified, commit: sha,
      recommendations: { buy: [{ rank: 1, code: "005930", name: "삼성전자", market: "KOSPI" }], sell: [] },
    });
    expect(publicationFromHistory(day, "5", sha, [verified])).toBeNull();
    expect(publicationFromHistory({ ...day, reconstructed: true }, "1", sha, [verified])).toBeNull();
    expect(publicationFromHistory({ ...day, verificationVersion: undefined }, "1", sha, [verified])).toBeNull();
    expect(publicationFromHistory(day, "1", sha, ["2026-12-09T10:30:00Z"])).toBeNull();
  });

  it("keeps the first published file immutable and tracks ranking periods independently", async () => {
    const root = await mkdtemp(join(tmpdir(), "stock-radar-published-"));
    try {
      const initial = publicationFromHistory(day, "1", sha, [verified])!;
      const revision = publicationFromHistory(day, "1", lateSha, [revised])!;
      const five = publicationFromHistory({ ...day, period: "5" }, "5", lateSha, [revised])!;
      expect(await listVerifiedPublications("1", root)).toEqual([]);
      expect(await saveVerifiedPublication(initial, root)).toBe(true);
      expect(await saveVerifiedPublication(revision, root)).toBe(false);
      expect(await saveVerifiedPublication(five, root)).toBe(true);
      expect(await listVerifiedPublications("1", root)).toEqual([initial]);
      expect(await listVerifiedPublications("5", root)).toEqual([five]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("excludes an empty publication and freezes the first ranked revision beside the legacy record", async () => {
    const root = await mkdtemp(join(tmpdir(), "stock-radar-empty-publication-"));
    try {
      const empty = { buy: [], sell: [] };
      expect(publicationFromHistory({ ...day, recommendations: empty }, "1", sha, [verified])).toBeNull();
      const initial = publicationFromHistory(day, "1", lateSha, [revised])!;
      const legacy = { ...initial, commit: sha, publishedAt: verified, recommendations: empty };
      expect(await saveVerifiedPublication(legacy, root)).toBe(false);

      const directory = join(root, verifiedPublicationDirectory, "1");
      await mkdir(directory, { recursive: true });
      const legacyPath = join(directory, `${day.date}.json`);
      const contents = JSON.stringify(legacy) + "\n";
      await writeFile(legacyPath, contents);
      expect(await listVerifiedPublications("1", root)).toEqual([]);
      expect(await saveVerifiedPublication(initial, root)).toBe(true);
      const subsequent = { ...initial, commit: "3".repeat(40), publishedAt: "2026-12-09T13:00:00.000Z" };
      expect(await saveVerifiedPublication(subsequent, root)).toBe(false);
      expect(await listVerifiedPublications("1", root)).toEqual([initial]);
      expect(await readFile(legacyPath, "utf8")).toBe(contents);
      expect(JSON.parse(await readFile(join(directory, `${day.date}.qualified.json`), "utf8"))).toEqual(initial);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("counts one ranked publication per date and keeps the earliest recorded publication", async () => {
    const root = await mkdtemp(join(tmpdir(), "stock-radar-duplicate-publication-"));
    try {
      const first = publicationFromHistory(day, "1", sha, [verified])!;
      const later = publicationFromHistory(day, "1", lateSha, [revised])!;
      expect(await saveVerifiedPublication(first, root)).toBe(true);
      const directory = join(root, verifiedPublicationDirectory, "1");
      await writeFile(join(directory, `${day.date}.qualified.json`), JSON.stringify(later));
      expect(await listVerifiedPublications("1", root)).toEqual([first]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
