import { krxCloseAt, krxCloseReadyAt, krxCloseTime } from "@/config/market-calendar";
import { minerviniUniverseIds, minerviniUniverses, type MinerviniUniverse } from "@/config/minervini";
import { latestDataTime } from "@/lib/format";
import { readInvestorPublication } from "@/lib/sources/investor-flow-publication";
import { readSectorPublication, type SectorPublication } from "@/lib/sources/sector-publication";
import { sectorSnapshotVersion } from "@/lib/sources/sector-returns";
import type { TossMarketFlow } from "@/lib/sources/toss-investor-flow";
import { reviewedCloseSession } from "./reviewed-close-session";

type Readiness = "ready" | "waiting" | "delayed" | "special-missing";
export type PostCloseStatusRow = {
  id: "sectors" | "flow-kospi" | "flow-kosdaq";
  label: string;
  basis: string;
  expectedDate: string | null;
  publishedDate: string | null;
  updatedAt: string | null;
  collectedAt?: string | null;
  status: Readiness;
  detail: string;
};

type InvestorPublication = Awaited<ReturnType<typeof readInvestorPublication>>;
type Publications = {
  sectors: SectorPublication | null;
  flows: InvestorPublication;
  sectorReadFailed?: boolean;
  flowReadFailed?: boolean;
};

const sectorSource = { id: "sectors", label: "섹터", basis: "코스피200·코스닥150 구성종목 · KRX 정규장 15:30 KST" } as const;
const flowSources = {
  kospi200: { id: "flow-kospi", label: "코스피 투자자 수급", basis: "토스증권 시장 전체 · KRX·NXT 합산" },
  kosdaq150: { id: "flow-kosdaq", label: "코스닥 투자자 수급", basis: "토스증권 시장 전체 · KRX·NXT 합산" },
} as const;

function verifiedTime(value: unknown, atLeast: number, atMost: number): value is string {
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return time >= atLeast && time <= atMost;
}

function sectorCoverage(publication: SectorPublication | null, date: string, now: number) {
  if (!publication || krxCloseTime(date) !== "15:30") return null;
  const coverage = minerviniUniverseIds.flatMap(universe => {
    const snapshot = publication.snapshots[universe][date];
    const closeAt = krxCloseAt(date);
    if (!snapshot || snapshot.version !== sectorSnapshotVersion || !verifiedTime(snapshot.fetchedAt, closeAt, now)) return [];
    const priced = snapshot.rows.filter(row => typeof row.price === "number" && Number.isFinite(row.price) && row.price > 0);
    if (!priced.length) return [];
    return [{
      label: minerviniUniverses[universe].name,
      total: snapshot.rows.length,
      closes: priced.length,
      returns: priced.filter(row => typeof row.returns["1d"] === "number" && Number.isFinite(row.returns["1d"])).length,
      fetchedAt: snapshot.fetchedAt,
    }];
  });
  return coverage.length === minerviniUniverseIds.length ? coverage : null;
}

function sectorStatus(expectedDate: string, now: number, { sectors, sectorReadFailed }: Publications): PostCloseStatusRow {
  const dates = Object.keys(sectors?.snapshots.kospi200 ?? {}).filter(date => date <= expectedDate).sort().reverse();
  let published: { date: string; coverage: NonNullable<ReturnType<typeof sectorCoverage>> } | undefined;
  for (const date of dates) {
    const coverage = sectorCoverage(sectors, date, now);
    if (coverage) { published = { date, coverage }; break; }
  }
  const common = {
    ...sectorSource,
    expectedDate,
    publishedDate: published?.date ?? null,
    updatedAt: published?.coverage ? latestDataTime(published.coverage.map(row => row.fetchedAt)) : null,
  };
  const closeTime = krxCloseTime(expectedDate);
  if (closeTime !== "15:30") {
    return { ...common, status: "special-missing", detail: `이 거래일의 정규장은 ${closeTime} KST에 마감되어 KRX 15:30 종가가 없습니다.` };
  }
  // The 16:20 backup worker is the documented second check for the 16:00 sector run.
  const delayed = now >= krxCloseReadyAt(expectedDate, 16 * 60 + 20);
  if (published?.date === expectedDate && published.coverage) {
    const counts = published.coverage.map(row => `${row.label} ${row.closes}/${row.total}`).join(" · ");
    const returns = published.coverage.map(row => `${row.label} ${row.returns}/${row.total}`).join(" · ");
    if (published.coverage.every(row => row.returns > 0)) {
      return { ...common, status: "ready", detail: `종가 확인 ${counts} · 일간 등락률 확인 ${returns}` };
    }
    try {
      const previous = reviewedCloseSession(new Date(krxCloseAt(expectedDate) - 1), 0);
      if (krxCloseTime(previous) !== "15:30") {
        return { ...common, status: "ready", detail: `종가 확인 ${counts} · 직전 거래일 ${previous}의 KRX 15:30 종가가 없어 일간 비교는 결측입니다.` };
      }
    } catch { /* The comparison remains unavailable without a verified calendar. */ }
    return { ...common, status: delayed ? "delayed" : "waiting", detail: `종가 확인 ${counts} · 일간 등락률 확인 ${returns}` };
  }
  return { ...common, status: delayed ? "delayed" : "waiting", detail: sectorReadFailed
    ? "섹터 게시본을 읽거나 검증하지 못했습니다."
    : delayed ? "16:20 KST 보완 확인 시각을 지났습니다. 해당 거래일의 두 지수 종가 게시를 확인하지 못했습니다."
      : "16:00 KST 수집 이후 게시 대기 중입니다. 16:20 KST에 보완 확인합니다." };
}

function readMarketFlow(snapshot: NonNullable<InvestorPublication>["snapshots"][number], universe: MinerviniUniverse, now: number) {
  if (snapshot.error || !snapshot.toss || snapshot.tossEncoding) return null;
  const flow = JSON.parse(snapshot.toss) as TossMarketFlow;
  const date = snapshot.as_of;
  if (flow.asOf !== date || flow.market !== minerviniUniverses[universe].market ||
    !verifiedTime(flow.collectedAt, krxCloseAt(date), now) || !Array.isArray(flow.points)) return null;
  const point = flow.points.at(-1);
  if (point?.date !== date || ![point.individual, point.foreign, point.institution].every(Number.isFinite)) return null;
  const updatedAt = verifiedTime(flow.latestUpdatedAt, 0, Date.parse(flow.collectedAt)) ? flow.latestUpdatedAt : null;
  return { date, updatedAt, collectedAt: flow.collectedAt };
}

function investorStatus(universe: MinerviniUniverse, expectedDate: string, now: number, { flows, flowReadFailed }: Publications): PostCloseStatusRow {
  const rows = (flows?.snapshots ?? []).filter(snapshot => snapshot.universe === universe && snapshot.view === "index" && snapshot.as_of <= expectedDate)
    .sort((left, right) => right.as_of.localeCompare(left.as_of));
  let published: ReturnType<typeof readMarketFlow> = null;
  for (const row of rows) {
    published = readMarketFlow(row, universe, now);
    if (published) break;
  }
  const common = {
    ...flowSources[universe],
    expectedDate,
    publishedDate: published?.date ?? null,
    updatedAt: published?.updatedAt ?? null,
    collectedAt: published?.collectedAt ?? null,
  };
  if (published?.date === expectedDate) {
    return { ...common, status: "ready", detail: "해당 거래일의 개인·외국인·기관 순매수 금액을 확인했습니다." };
  }
  const cutoffMinutes = krxCloseTime(expectedDate) === "15:30" ? 16 * 60 : 17 * 60;
  const cutoff = krxCloseReadyAt(expectedDate, cutoffMinutes);
  const failed = rows.some(row => row.as_of === expectedDate && !!row.error);
  const delayed = failed || now >= cutoff;
  const cutoffLabel = cutoffMinutes === 16 * 60 ? "16:00" : "17:00";
  return { ...common, status: delayed ? "delayed" : "waiting", detail: flowReadFailed
    ? "수급 게시본을 읽거나 검증하지 못했습니다."
    : failed ? "해당 거래일의 시장 수급 수집이 완료되지 않았습니다."
      : delayed ? `${cutoffLabel} KST 수집 예정 시각을 지났습니다. 해당 거래일의 시장 수급 게시를 확인하지 못했습니다.`
        : `${cutoffLabel} KST 예약 수집 이후 게시를 기다리고 있습니다.` };
}

export function postCloseStatus(now: Date, publications: Publications): PostCloseStatusRow[] {
  let expectedDate: string;
  try {
    expectedDate = reviewedCloseSession(now, 0);
  } catch {
    return [sectorSource, ...Object.values(flowSources)].map(source => ({
      ...source, expectedDate: null, publishedDate: null, updatedAt: null,
      status: "waiting", detail: "KRX 캘린더에서 완료 거래일 또는 특별 운영 시각을 확인하고 있습니다.",
    }));
  }
  const time = now.getTime();
  return [sectorStatus(expectedDate, time, publications), ...minerviniUniverseIds.map(universe => investorStatus(universe, expectedDate, time, publications))];
}

export async function loadPostCloseStatus(now = new Date()): Promise<PostCloseStatusRow[]> {
  const [sectors, flows] = await Promise.allSettled([readSectorPublication(), readInvestorPublication()]);
  return postCloseStatus(now, {
    sectors: sectors.status === "fulfilled" ? sectors.value : null,
    flows: flows.status === "fulfilled" ? flows.value : null,
    sectorReadFailed: sectors.status === "rejected",
    flowReadFailed: flows.status === "rejected",
  });
}
