import { loadEnv } from "@/lib/env";
import { collectDashboard } from "./collect-dashboard";

loadEnv();

const interval = Number(process.env.POLL_INTERVAL_MS || 20_000);
let running = false;

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await collectDashboard({
      onInvestorFlow(result) {
        if (!result.ok) console.error("investor-flow", result.error);
      },
      onQuotes(reports) {
        console.log(new Date().toISOString(), reports.map(report => report.source + ":" + report.status).join(" "));
      },
      onSnapshot(label, board) {
        if (board.stale) console.error(label, board.error);
      },
    });
  } catch (error) {
    console.error(error);
  } finally {
    running = false;
  }
}

void tick();
setInterval(() => {
  void tick();
}, interval);
