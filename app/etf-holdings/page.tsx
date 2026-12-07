import { SemiconductorBoard } from "@/components/SemiconductorBoard";
import { etfCollectionRound } from "@/lib/etf/collection-session";
import { readEtfPublication } from "@/lib/etf/publication";
import { latestDataTime } from "@/lib/format";
export const dynamic = "force-dynamic";
export default async function EtfHoldingsPage() {
  const publication = await readEtfPublication();
  let expected: string | null = null;
  try {
    expected = etfCollectionRound(new Date()).expected;
    const latestPublished = latestDataTime(publication.snapshots.map(snapshot => snapshot.asOf));
    if (latestPublished && latestPublished > expected) expected = latestPublished;
  } catch { /* unverified calendar */ }
  return <SemiconductorBoard publication={publication} expected={expected} />;
}
