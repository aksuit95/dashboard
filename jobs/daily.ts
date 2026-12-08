import { loadEnv } from "@/lib/env";
import { collectDashboard } from "./collect-dashboard";

loadEnv();

async function main(): Promise<void> {
  await collectDashboard({
    onInvestorFlow(result) {
      if (!result.ok) {
        console.error("investor-flow", result.error);
        process.exitCode = 1;
      }
    },
    onQuotes(reports) {
      for (const report of reports) console.log([report.status, report.source, report.message].join("\t"));
    },
    onSnapshot(label, board) {
      console.log([label, board.snapshot?.asOf ?? "—", board.error ?? "ok"].join("\t"));
      if (board.stale) process.exitCode = 1;
    },
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
