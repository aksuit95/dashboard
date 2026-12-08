import { minerviniUniverseIds } from "@/config/minervini";
import { getDb } from "@/lib/db/client";
import { ingestQuotes } from "@/lib/ingest/run";
import { collectInvestorDaily } from "@/lib/sources/investor-flow-daily";
import { loadMinervini } from "@/lib/sources/minervini-daily";
import { loadSectors } from "@/lib/sources/sector-returns-daily";

type CollectionCallbacks = {
  onInvestorFlow: (result: Awaited<ReturnType<typeof collectInvestorDaily>>) => void;
  onQuotes: (reports: Awaited<ReturnType<typeof ingestQuotes>>) => void;
  onSnapshot: (label: string, board: Awaited<ReturnType<typeof loadMinervini | typeof loadSectors>>) => void;
};

export async function collectDashboard(callbacks: CollectionCallbacks): Promise<void> {
  const db = getDb();
  callbacks.onInvestorFlow(await collectInvestorDaily(db));
  callbacks.onQuotes(await ingestQuotes(db));

  for (const universe of minerviniUniverseIds) {
    callbacks.onSnapshot("minervini:" + universe, await loadMinervini(db, new Date(), fetch, universe));
    callbacks.onSnapshot("sectors:" + universe, await loadSectors(db, new Date(), fetch, universe));
  }
}
