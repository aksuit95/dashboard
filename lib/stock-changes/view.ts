import { loadChangeBoard, type ChangeBoard } from "./board";
import { loadFiveSessionMarketContext } from "./five-session-market-context";
import { loadScoreChanges } from "./publication";
import type { RecommendationPeriod } from "./recommendations";

async function buildView(pending: Promise<ChangeBoard>, period: RecommendationPeriod) {
  const board = await pending;
  const comparison = await loadScoreChanges(board, period);
  const context = period === "5"
    ? await loadFiveSessionMarketContext(comparison.date ?? board.date, new Date(board.generatedAt))
    : board.context;
  return { board, comparison, context };
}

// Both KRX close and publication boundaries fall on minute boundaries.
// Only cache the common analysis, before applying search, filters or API limits.
let current: {
  minute: number;
  board: Promise<ChangeBoard>;
  views: Partial<Record<RecommendationPeriod, ReturnType<typeof buildView>>>;
} | undefined;

export function loadChangeView(period: RecommendationPeriod) {
  if (process.env.VERCEL !== "1") return buildView(loadChangeBoard(), period);
  const now = Date.now();
  const minute = Math.floor(now / 60_000);
  if (current?.minute !== minute) {
    current = { minute, board: loadChangeBoard(new Date(now)), views: {} };
  }
  const entry = current;
  if (!entry.views[period]) {
    const invalidate = () => { if (current === entry) current = undefined; };
    const pending = buildView(entry.board, period);
    pending.then(({ board }) => { if (board.error) invalidate(); }, invalidate);
    entry.views[period] = pending;
  }
  return entry.views[period];
}
