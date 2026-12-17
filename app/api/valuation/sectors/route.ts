import { publicDataHeaders } from "@/lib/public-data-headers";
import { isMinerviniUniverse } from "@/config/minervini";
import { krxCloseTime, krxCloseTimeKst } from "@/config/market-calendar";
import { resolveSectorDate, sectorDateRange, sectorPublicationClock } from "@/lib/market/sector-date";
import { readSectorPublication } from "@/lib/sources/sector-publication";
import { indexPeriodReturns, readIndexPublication } from "@/lib/sources/sector-index";
import { matchingCaps, readSectorCaps } from "@/lib/sources/sector-market-caps";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const universe = params.get("universe") ?? "kospi200";
  if (!isMinerviniUniverse(universe)) return Response.json({ error: "지원하지 않는 지수" }, { status: 400 });
  const date = params.get("date");
  const publication = await readSectorPublication();
  if (!publication) return Response.json({ error: "섹터 데이터 수집·배포 대기 중입니다." }, { status: 503 });
  const publicationClock = sectorPublicationClock(publication.latestDate);
  const range = sectorDateRange(publicationClock);
  let session: string;
  try { session = date ? resolveSectorDate(date, publicationClock) : publication.latestDate; }
  catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
  const snapshot = publication.snapshots[universe][session];
  if (!snapshot) return Response.json({ error: "선택한 거래일의 배포 데이터가 없습니다." }, { status: 404 });
  const indices = await readIndexPublication().catch(() => null);
  const standardClose = krxCloseTime(session) === "15:30";
  const index = indices?.series[universe]?.[session];
  const indexDaily = index && (standardClose && krxCloseTime(index.previousDate) === "15:30" ||
    indices?.source === "NAVER_KRX_INDEX" && index.priceTime === `${krxCloseTime(session)} KST`) ? index : null;
  const caps = await readSectorCaps().catch(() => null);
  const hasRegularClose = standardClose || snapshot.priceTime === krxCloseTimeKst(session);
  const capsPriceTime = caps?.priceTimeByDate?.[session] ?? null;
  const marketCaps = standardClose || capsPriceTime === krxCloseTimeKst(session) ? matchingCaps(snapshot.rows, caps?.dates[session]) : {};
  return Response.json({ snapshot, indexDaily, indexReturns: indexPeriodReturns(indices, universe, session), marketCaps, marketCapsPriceTime: capsPriceTime, stale: publication.needsRefresh === true, expectedDate: session, error: hasRegularClose ? (publication.needsRefresh ? "KRX 정규장 기준 등락률 재수집을 기다리고 있습니다." : null) : `${session} KRX 정규장 종가가 없습니다.`, ...range, requestedDate: date ?? range.latestDate, publishedAt: publication.publishedAt }, { headers: publicDataHeaders(hasRegularClose && !publication.needsRefresh ? 300 : 0) });
}
