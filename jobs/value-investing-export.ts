import fs from "node:fs";
import { minerviniUniverseIds } from "@/config/minervini";
import { syncValueMembership, collectValueBoard, refreshValueBoardPrices, refreshValueBoardRates, refreshValueBoardsFromMarketCaps } from "@/lib/value-investing/board";
import { collectValuePublication } from "@/lib/value-investing/source";

for (const file of [".env.local", ".env"]) if (fs.existsSync(file)) process.loadEnvFile(file);
async function main() {
  if (process.argv.includes("--sync-membership")) {
    await syncValueMembership();
    return;
  }
  if (process.argv.includes("--rates-only")) {
    await refreshValueBoardRates();
    return;
  }
  if (process.argv.includes("--from-market-caps")) {
    await refreshValueBoardsFromMarketCaps();
    return;
  }
  if (process.argv.includes("--shift-up")) {
    const data = await collectValuePublication(new Date(), console.log);
    console.log(`시프트업 재무 ${data.reports.length}건 · KRX ${data.market?.date ?? "결측"} · ECOS ${data.rate?.date ?? "결측"}`);
    for (const warning of data.warnings) console.warn(warning);
    if (data.warnings.length) process.exitCode = 1;
    return;
  }
  const indexes = minerviniUniverseIds.filter(universe => process.argv.includes(`--${universe}`));
  if (indexes.length > 1) throw new Error("한 번에 하나의 가치투자 지수를 지정해 주세요.");
  const [index] = indexes;
  const now = new Date();
  const board = process.argv.includes("--prices-only") ? await refreshValueBoardPrices(now, index) :
    await collectValueBoard(now, console.log, index, !!index && process.argv.includes("--cached-dart"));
  for (const { company, data } of board.stocks) if (data.warnings.length) console.warn(company.name, data.warnings.join(" · "));
  const missing = board.stocks.filter(({ company, data }) => !data.market || (!company.valuationExcluded && !data.reports.length));
  console.log(`가치투자 ${board.stocks.length}종목 · KRX ${board.marketDate} · 시세 또는 재무 결측 ${missing.length}종목`);
  if (missing.length) process.exitCode = 1;
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "가치투자 수집 실패");
  process.exitCode = 1;
});
