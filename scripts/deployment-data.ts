import { mkdir, readdir, writeFile } from "node:fs/promises";
import { buildSignalInputs } from "@/lib/stock-changes/signal-inputs";
import { marketLivePublicationDir, readMarketLivePublication } from "@/lib/sources/market-live-publication";
import type { MarketLiveClosingSnapshot } from "@/lib/market/market-live";

async function main() {
  await mkdir(".dashboard-build", { recursive: true });
  const inputs = await buildSignalInputs();
  await writeFile(".dashboard-build/signal-inputs.json", JSON.stringify(inputs));

  const closes: Record<string, MarketLiveClosingSnapshot> = {};
  const files = await readdir(marketLivePublicationDir).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const file of files.sort()) {
    if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(file)) continue;
    const date = file.slice(0, -5);
    const close = readMarketLivePublication(date)?.closingSnapshot;
    if (close) closes[date] = close;
  }
  await writeFile(".dashboard-build/krx-closes.json", JSON.stringify(closes));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
