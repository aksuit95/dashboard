import { deploymentReader } from "@/lib/deployment-reader";
import fs from "node:fs/promises";
import path from "node:path";
import { atomicJson } from "@/lib/atomic-json";
import { krxCloseTime, krxCloseTimeKst } from "@/config/market-calendar";
import { minerviniUniverseIds, minerviniUniverses, type MinerviniUniverse } from "@/config/minervini";
import { calculateReturns } from "@/lib/market/sector-returns";
import { resolveSectorDate, sectorDateRange } from "@/lib/market/sector-date";
import { fetchSectorSnapshots, sectorSnapshotVersion, type SectorSnapshot } from "./sector-returns";

export type SectorPublication = { schemaVersion: 1; latestDate: string; publishedAt: string; needsRefresh?: boolean; snapshots: Record<MinerviniUniverse, Record<string, SectorSnapshot>> };
export const sectorPublicationPath = path.join(process.cwd(), "data", "sectors", "board.json");
export function publicationDates(now = new Date()) {
  const { latestDate } = sectorDateRange(now);
  return [...new Set(Array.from({ length: 30 }, (_, i) => {
    const date = new Date(Date.parse(`${latestDate}T00:00:00Z`) - i * 86400000).toISOString().slice(0, 10);
    return resolveSectorDate(date, now);
  }))].sort();
}
export function validateSectorPublication(value: unknown, allowLegacy = false): SectorPublication {
  const data = value as SectorPublication;
  if (data?.schemaVersion !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(data.latestDate) || !Number.isFinite(Date.parse(data.publishedAt))) throw new Error("배포용 섹터 JSON 형식 오류");
  let dates: string[] | undefined;
  for (const universe of minerviniUniverseIds) {
    const snapshots = data.snapshots?.[universe];
    const keys = Object.keys(snapshots ?? {}).sort();
    if (!keys.length || keys.at(-1) !== data.latestDate || (dates && JSON.stringify(dates) !== JSON.stringify(keys))) throw new Error("두 지수의 배포 기준일 불일치");
    dates = keys;
    for (const [asOf, snapshot] of Object.entries(snapshots)) {
      const spec = minerviniUniverses[universe];
      if (snapshot.asOf !== asOf || snapshot.universe !== universe || snapshot.priceBasis !== "KRX_REGULAR_CLOSE" || (snapshot.version !== sectorSnapshotVersion && (!allowLegacy || (snapshot.version !== 4 && snapshot.version !== 5))) || !Array.isArray(snapshot.rows) || snapshot.rows.length < spec.minSize || snapshot.rows.length > spec.maxSize || new Set(snapshot.rows.map(row => row.code)).size !== snapshot.rows.length) throw new Error(`${universe} ${asOf} 배포 스냅샷 검증 실패`);
      if (snapshot.version === sectorSnapshotVersion && snapshot.priceTime !== krxCloseTimeKst(asOf)) throw new Error("섹터 종가 시각 오류");
      for (const row of snapshot.rows) {
        if (row.price !== null && (!Number.isFinite(row.price) || row.price <= 0)) throw new Error("배포 종가 오류");
        const returns = Object.values(row.returns);
        if (returns.some(value => value !== null && !Number.isFinite(value))) throw new Error("배포 등락률 오류");
        if (snapshot.version < sectorSnapshotVersion && krxCloseTime(asOf) !== "15:30" && (row.price !== null || returns.some(value => value !== null))) throw new Error(`${asOf} KRX 15:30 종가 결측`);
      }
    }
  }
  return data;
}
const deployedSectors = deploymentReader(() => loadSectorPublication(sectorPublicationPath));

export function readSectorPublication(file = sectorPublicationPath) {
  return file === sectorPublicationPath ? deployedSectors() : loadSectorPublication(file);
}

async function loadSectorPublication(file: string): Promise<SectorPublication | null> {
  try {
    const data = JSON.parse(await fs.readFile(file, "utf8")) as SectorPublication;
    // Version 4 confirms the day's close but can contain returns based on a special-session close.
    for (const universe of minerviniUniverseIds) {
      for (const snapshot of Object.values(data.snapshots?.[universe] ?? {})) {
        if (snapshot.version === 5) data.needsRefresh = true;
        if (snapshot.version !== 4 || snapshot.priceBasis !== "KRX_REGULAR_CLOSE" || !Array.isArray(snapshot.rows)) continue;
        data.needsRefresh = true;
        for (const row of snapshot.rows) {
          if (krxCloseTime(snapshot.asOf) !== "15:30") row.price = null;
          row.returns = calculateReturns([]);
        }
      }
    }
    return validateSectorPublication(data, true);
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
export async function exportSectorPublication(file = sectorPublicationPath, now = new Date(), collect = fetchSectorSnapshots, force = false) {
  const latestDate = sectorDateRange(now).latestDate;
  const previous = await readSectorPublication(file);
  if (previous?.latestDate === latestDate && !previous.needsRefresh && !force) return { changed: false, publication: previous };
  if (previous && previous.latestDate > latestDate) throw new Error("배포 기준일 역행 · 기존 JSON을 유지합니다.");
  const dates = publicationDates(now);
  const snapshots = {} as SectorPublication["snapshots"];
  // Both universes must succeed before the single atomic publication file is replaced.
  for (const universe of minerviniUniverseIds) {
    const result = await collect(dates, universe, fetch, now);
    if (JSON.stringify(result.map(s => s.asOf).sort()) !== JSON.stringify(dates)) throw new Error("배포용 날짜 누락");
    snapshots[universe] = Object.fromEntries(result.map(snapshot => [snapshot.asOf, snapshot]));
  }
  const publication = validateSectorPublication({ schemaVersion: 1, latestDate, publishedAt: now.toISOString(), snapshots });
  await atomicJson(file, publication);
  return { changed: true, publication };
}
