import { readdirSync } from "node:fs";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

// Next 15 matches tracing rules against route substrings. Exclude explicit files
// so that Windows and Linux builds resolve the same published data.
const jsonFiles = (folder: string) => {
  const dir = "./data/" + folder;
  try {
    return readdirSync(dir).filter(name => name.endsWith(".json")).map(name => dir + "/" + name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
};
const financials = jsonFiles("financials");
const replay = jsonFiles("market-live-publication");
const flows = "./data/investor-flow/board.json";
const closes = "./.dashboard-build/krx-closes.json";
const stockChangeFiles = [
  "./data/stock-changes/scores.json",
  "./data/stock-changes/five-session-backfill.json",
  "./data/stock-changes/sector-turnover-backfill.json",
  "./data/stock-changes/closing-activity-backfill.json",
  "./data/stock-radar/board.json", "./data/sectors/board.json", "./data/investor-flow/board.json",
  "./data/valuation/market-caps.json", "./data/stock-returns/board.json",
  "./data/stocks.json", "./data/short-selling-kosdaq150/stocks.json", "./data/market_alerts.json",
  "./data/lending.json", "./data/short-selling-kosdaq150/lending.json", closes,
  "./data/minervini/board.json", "./data/events/board.json", "./data/etf/holdings.json", "./data/pension/board.json",
  "./.dashboard-build/signal-inputs.json", "./data/valuation/annual-estimates.json",
  "./data/proxy-close/board.json", "./data/market-liquidity/*.json", "./public/data/market-indicators-live/sox*.json",
];

const nextConfig: NextConfig = {
  serverExternalPackages: ["node:sqlite"],
  outputFileTracingExcludes: {
    "/*": ["./tmp/**/*", "./data/*.sqlite*", "./data/financials/archive/**/*", "./.shorting-cache/**/*",
      "./data/market.sqlite", "./data/market-live-archive.sqlite", ...jsonFiles("financials/archive")],
    "/stock-changes": [...financials, ...jsonFiles("value-investing"), ...replay],
    "/stock-changes/history": [flows, "./data/stock-radar/board.json", "./data/stock-changes/scores.json",
      "./data/sectors/board.json", "./data/etf/holdings.json", "./data/stock-returns/board.json",
      "./data/valuation/market-caps.json", "./.dashboard-build/signal-inputs.json", closes],
    "/value-investing": [...financials, flows, "./data/sectors/board.json"],
    "/api/market-live(?!/)": replay, // /archive needs the full minute-by-minute replay.
    "/api/briefing/automatic": [flows, "./data/sectors/board.json"],
    "/market-liquidity": [flows, "./data/sectors/board.json"],
    "/api/investor-flow/pension": [flows],
  },
  outputFileTracingIncludes: { "/etf-holdings": ["./data/etf/holdings.json"], "/api/investor-flow/pension": ["./data/pension/board.json"], "/risk": ["./public/data/market-indicators-live/*.json"], "/adr": ["./data/adr/board.json", "./data/market-liquidity/board.json", "./data/market-liquidity/kofia.json"], "/events": ["./data/events/board.json"], "/api/proxy/adr-premium": ["./data/proxy-close/board.json"], "/api/proxy/samsung-preferred": ["./data/proxy-close/board.json"], "/api/minervini": ["./data/minervini/board.json"], "/api/valuation/us-sectors": ["./data/us-sectors/board.json"],
    "/api/cron/proxy-close/*": ["./data/proxy-close/board.json"],
    "/api/briefing": ["./public/data/market-indicators-live/kospi*.json", "./public/data/market-indicators-live/kosdaq*.json", "./data/sectors/board.json", "./data/investor-flow/board.json", "./data/index-technical/breadth.json", "./data/market-liquidity/board.json", "./data/market-liquidity/kofia.json"],
    "/api/briefing/automatic": ["./public/data/briefing-archive/*.json"],
    "/api/briefing/automatic/pdf": ["./public/data/briefing-archive/*.json"],
    "/health": ["./data/sectors/board.json", "./data/investor-flow/board.json"],
    "/api/market-live": ["./data/sectors/board.json", "./data/valuation/market-caps.json", closes, "./public/data/market-indicators-live/kospi*.json", "./public/data/market-indicators-live/kosdaq*.json"],
    "/api/market-live/archive": ["./data/sectors/board.json", "./data/sectors/market-caps.json", "./data/valuation/market-caps.json", "./data/market-live-publication/*.json", "./public/data/market-indicators-live/kospi*.json", "./public/data/market-indicators-live/kosdaq*.json"],
    "/api/rising": ["./data/sectors/board.json", "./data/sectors/market-caps.json"],
    "/api/valuation/sectors": ["./data/sectors/board.json", "./data/sectors/index-daily.json", "./data/sectors/market-caps.json"],
    "/api/investor-flow": ["./data/investor-flow/board.json"],
    "/api/investor-flow/toss": ["./data/investor-flow/board.json"],
    "/market-liquidity": ["./data/market-liquidity/board.json", "./data/market-liquidity/kofia.json"],
    "/api/stock-returns": ["./data/stock-returns/board.json"],
    "/stock-radar": ["./data/stock-radar/board.json"],
    "/stock-changes": [...stockChangeFiles, "./data/stock-changes/history/*.json", "./data/stock-changes/history/five-session/*.json", "./data/stock-changes/history/contrarian/*.json"],
    "/stock-changes/history": [
      "./data/stock-changes/history/contrarian/*.json",
      "./data/stock-changes/history/contrarian-performance.json",
      "./public/data/market-indicators-live/kospi*.json", "./public/data/market-indicators-live/kosdaq*.json",
      "./data/stock-changes/history/*.json", "./data/stock-changes/history/five-session/*.json",
      "./data/stock-changes/verified-publications/*/*.json", "./data/stock-changes/verified-performance/*/*.json",
    ],
    "/api/stock-changes": stockChangeFiles,
    "/index-technical": ["./data/index-technical/*.json", "./data/adr/board.json"],
    "/api/stock-radar/[code]": ["./data/stock-radar/board.json"],
    "/api/investment-risk": ["./data/valuation/market-caps.json"],
    "/api/investment-risk/outlook": ["./data/investment-risk/closes.json", "./data/financials/board.json", "./data/financials/kosdaq150.json"],
    "/api/financials": ["./data/financials/board.json", "./data/financials/kosdaq150.json", "./data/valuation/market-caps.json"],
    "/api/financials/[code]": ["./data/financials/board.json", "./data/financials/kosdaq150.json"],
    "/value-investing": ["./data/value-investing/*.json"],
    "/value-investing/[code]": ["./data/value-investing/*.json"],
    "/api/valuation/stocks/market-caps": ["./data/valuation/market-caps.json"] },
};

export default function config(phase: string): NextConfig {
  const development = phase === PHASE_DEVELOPMENT_SERVER;
  return {
    ...nextConfig,
    // Keep the primary local dashboard separate from other dev servers and production builds.
    distDir: development ? (process.env.PORT === "3000" ? ".next-dev-3000" : ".next-dev") : ".next",
    ...(development && {
      // Keep recently visited dashboard chunks available to open tabs.
      onDemandEntries: { maxInactiveAge: 60 * 60 * 1000, pagesBufferLength: 12 },
    }),
  };
}
