import { sectorNames, type Sector } from "@/config/sectors";
import type { MinerviniStock } from "@/lib/market/minervini";

export const returnPeriods = [
  { id: "1d", label: "일간", days: 1 }, { id: "1w", label: "1W", days: 5 },
  { id: "1m", label: "1M", days: 21 }, { id: "3m", label: "3M", days: 63 },
  { id: "6m", label: "6M", days: 126 }, { id: "1y", label: "1Y", days: 252 },
] as const;
export const sectorReturnPeriods = [...returnPeriods, { id: "ytd", label: "YTD" }] as const;
export type ReturnPeriod = typeof sectorReturnPeriods[number]["id"];
export type Returns = Record<Exclude<ReturnPeriod, "ytd">, number | null> & { ytd?: number | null };
export type SectorStock = MinerviniStock & { sector: Sector; industry: string | null; price: number | null; returns: Returns };

/** The exchange's last completed session in the preceding calendar year. */
export function previousYearEndSession(sessions: readonly string[], asOf: string) {
  const previousYear = String(Number(asOf.slice(0, 4)) - 1);
  return sessions.findLast(date => date.startsWith(previousYear + "-"));
}

export function calculateReturns(bars: { date?: string; close: number | null }[], ytdBaseDate?: string): Returns {
  const last = bars.at(-1)?.close;
  return Object.fromEntries(sectorReturnPeriods.map(p => {
    const base = p.id === "ytd"
      ? ytdBaseDate === undefined ? null : bars.find(bar => bar.date === ytdBaseDate)?.close
      : bars[bars.length - 1 - p.days]?.close;
    return [p.id, last != null && Number.isFinite(last) && last > 0 && base != null && Number.isFinite(base) && base > 0 ? (last / base - 1) * 100 : null];
  })) as Returns;
}
export type SectorWeight = "equal" | "marketCap";
export function summarizeSectors<T extends string>(
  rows: readonly { code: string; sector: T; returns: Returns }[],
  weight: SectorWeight = "equal",
  caps: Record<string, number> = {},
  sectors: readonly string[] = sectorNames,
) {
  return sectors.map(sector => {
    const members = rows.filter(r => r.sector === sector);
    const coverage = {} as Record<ReturnPeriod, number>;
    const returns = Object.fromEntries(sectorReturnPeriods.map(p => {
      const values = members.flatMap(r => {
        const value = r.returns[p.id], cap = caps[r.code];
        if (value == null || !Number.isFinite(value) || (weight === "marketCap" && (!Number.isFinite(cap) || cap <= 0))) return [];
        return [{ value, weight: weight === "marketCap" ? cap : 1 }];
      });
      coverage[p.id] = values.length;
      const total = values.reduce((sum, item) => sum + item.weight, 0);
      return [p.id, total ? values.reduce((sum, item) => sum + item.value * item.weight, 0) / total : null];
    })) as Returns;
    return { sector, count: members.length, returns, coverage };
  });
}
