export type FlowPoint = { date: string; foreign: number | null; institution: number | null };

type RankedCandidate = {
  rank: number;
  stock: { code: string; change: number | null };
  trend?: { rs: number };
};

// Use the five KRX sessions ending on the signal date, oldest first.
// Keep the original rank for auditing. Never fill unused slots.
export function contrarianBuys<T extends RankedCandidate>(
  sells: readonly T[], date: string, sessions: readonly string[], flows: ReadonlyMap<string, readonly FlowPoint[]>,
) {
  return selectContrarian(sells, date, sessions, flows, "buy", 4);
}

export function selectContrarian<T extends RankedCandidate>(
  candidates: readonly T[], date: string, sessions: readonly string[],
  flows: ReadonlyMap<string, readonly FlowPoint[]>,
  side: "buy" | "sell", threshold: number,
) {
  if (sessions.length !== 5 || sessions[4] !== date ||
      sessions.some((d, i) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || (i > 0 && d <= sessions[i-1]))) {
    throw new Error("신호일까지 연속 5거래일이 필요합니다.");
  }
  const direction = side === "buy" ? 1 : -1;
  const base = candidates.flatMap(candidate => {
    const { code, change } = candidate.stock;
    if (change == null || !Number.isFinite(change) || change * direction > -threshold + 1e-10) return [];
    const points = (flows.get(code) ?? []).filter(p => sessions.includes(p.date));
    if (points.length !== 5 || points.some((p, i) => p.date !== sessions[i] ||
        !Number.isFinite(p.foreign) || !Number.isFinite(p.institution))) return [];
    const foreign = points.reduce((a, p) => a + p.foreign!, 0);
    const institution = points.reduce((a, p) => a + p.institution!, 0);
    if (institution * direction >= 0 || foreign * direction < 0) return [];
    const rs = candidate.trend?.rs;
    const rs70 = rs !== undefined && Number.isFinite(rs) && rs >= 70 && rs <= 100;
    return [{ candidate, institution, foreign, rs70 }];
  }).sort((a, b) => a.candidate.rank - b.candidate.rank);
  return { base, withRS: base.filter(x => x.rs70) };
}
