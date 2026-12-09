import { fetchNaverCashIndex } from "@/lib/sources/naver-cash-index";
import { readKrxCashIndexPublication } from "@/lib/sources/krx-cash-index-publication";
import path from "node:path";
import { resolvePeriod } from "@/lib/market/briefing";
import { readSectorPublication } from "@/lib/sources/sector-publication";
import { readInvestorPublication } from "@/lib/sources/investor-flow-publication";
import { summarizeBriefingMovers } from "@/lib/market/briefing-movers";
import { summarizeClosingBriefing } from "@/lib/market/briefing-insights";
import { summarizeBriefingDerivatives } from "@/lib/market/briefing-derivatives";
import { summarizeBriefingFunding } from "@/lib/market/briefing-funding";
import { readIndexBreadth } from "@/lib/sources/index-breadth";
import { readBaseLiquidityPublication, readKofiaPublication } from "@/lib/sources/market-liquidity-publication";
import { krxCloseTime } from "@/config/market-calendar";

export async function buildBriefing(type: "daily" | "weekly", selected: string, root = process.cwd(), now = new Date()) {
    const period = resolvePeriod(type, selected, now);
    const breadthPublication = type === "daily"
      ? readIndexBreadth(path.join(root, "data", "index-technical", "breadth.json")).catch(() => null)
      : Promise.resolve(null);
    const liquidityPublications = Promise.all([
      readBaseLiquidityPublication(path.join(root, "data", "market-liquidity", "board.json")).catch(() => null),
      readKofiaPublication(path.join(root, "data", "market-liquidity", "kofia.json")).catch(() => null),
    ]);
    const indices = await Promise.all((["kospi", "kosdaq"] as const).map(async (id) => {
      try {
        const published = await readKrxCashIndexPublication(id, root).catch(() => null);
        const savedCloses = new Map(published?.points.map(point => [point.date, point.value]));
        const required = [period.base, ...period.days];
        const missing = required.filter(date => savedCloses.get(date) == null);
        const missingSpecial = missing.find(date => krxCloseTime(date) !== "15:30");
        if (missingSpecial) throw new Error(missingSpecial + " KRX 정규장 " + krxCloseTime(missingSpecial) + " 지수 종가가 없습니다.");
        const backup = missing.length ? await fetchNaverCashIndex(id === "kospi" ? "KOSPI" : "KOSDAQ", missing[0], missing.at(-1)!) : [];
        const points = required.map(date => {
          const value = savedCloses.get(date);
          if (value != null) return { date, value, fetchedAt: published?.fetchedAt ?? null };
          const close = backup.find(bar => bar.date === date)?.close;
          if (close == null) throw new Error(date + " 네이버 KRX 정규장 지수 종가가 없습니다.");
          return { date, value: close, fetchedAt: new Date().toISOString() };
        });
        const base = points[0].value, close = points.at(-1)!.value;
        const fetchedAt = points.flatMap(point => point.fetchedAt ? [point.fetchedAt] : [])
          .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
        const values = points.map(({ date, value }) => ({ date, value }));
        const comparisonDate = [period.base, period.end].find(date => krxCloseTime(date) !== "15:30");
        return { id, values, close, change: comparisonDate ? null : close - base, percent: comparisonDate ? null : (close / base - 1) * 100,
          fetchedAt, error: comparisonDate ? comparisonDate + " KRX 15:30 비교 종가가 결측입니다." : null };
      } catch (error) { return { id, values: [], close: null, change: null, percent: null, fetchedAt: null, error: (error as Error).message }; }
    }));
    const sectors = await readSectorPublication(path.join(root, "data/sectors/board.json")).then(pub => ["kospi200", "kosdaq150"].map(universe => {
      const snapshots = pub?.snapshots[universe as "kospi200" | "kosdaq150"];
      const last = snapshots?.[period.end], base = snapshots?.[period.base];
      if (!last || (type === "weekly" && !base)) return { universe, rows: [], fetchedAt: null, error: "해당 날짜의 섹터 스냅샷이 없습니다." };
      const groups = new Map<string, { total: number; values: number[] }>();
      for (const row of last.rows) {
        const group = groups.get(row.sector) ?? { total: 0, values: [] }; group.total++;
        const previous = base?.rows.find(r => r.code === row.code)?.price;
        const value = type === "daily" ? row.returns["1d"] : row.price != null && previous != null && previous > 0 ? (row.price / previous - 1) * 100 : null;
        if (value != null && Number.isFinite(value)) group.values.push(value);
        groups.set(row.sector, group);
      }
      const rows = [...groups].map(([name, g]) => ({ name, total: g.total, valid: g.values.length, value: g.values.length ? g.values.reduce((a, b) => a + b, 0) / g.values.length : null })).filter(r => r.value !== null).sort((a, b) => b.value! - a.value! || a.name.localeCompare(b.name, "ko"));
      const movers = summarizeBriefingMovers(last.rows, base?.rows, type === "weekly");
      const hasMissing = [...groups.values()].some(group => group.values.length < group.total);
      return { universe, rows, movers, hasMissing, fetchedAt: last.fetchedAt, error: rows.length ? null : "유효한 섹터 수익률이 없습니다." };
    })).catch(() => ["kospi200", "kosdaq150"].map(universe => ({ universe, rows: [], fetchedAt: null, error: "섹터 자료를 읽거나 검증할 수 없습니다." })));
    const flows = await readInvestorPublication(path.join(root, "data/investor-flow/board.json")).then(pub => ["kospi200", "kosdaq150"].map(universe => {
      const row = pub?.snapshots.find(s => s.as_of === period.end && s.universe === universe && s.view === "index" && !s.error && s.toss);
      if (!row?.toss) return { universe, points: [], collectedAt: null, updatedAt: null, missing: period.days, error: "해당 기준일 수급 스냅샷이 없습니다." };
      const data = JSON.parse(row.toss) as { asOf: string; collectedAt: string; latestUpdatedAt: string; points: { date: string; individual: number | null; foreign: number | null; institution: number | null }[] };
      const points = period.days.map(date => data.points.find(x => x.date === date)).filter((x): x is NonNullable<typeof x> => !!x);
      const missing = period.days.filter(date => !points.some(x => x.date === date && [x.individual, x.foreign, x.institution].every(v => typeof v === "number" && Number.isFinite(v))));
      return { universe, points, collectedAt: data.collectedAt, updatedAt: data.latestUpdatedAt, missing, error: missing.length ? "일부 거래일 수급이 결측입니다." : null };
    })).catch(() => ["kospi200", "kosdaq150"].map(universe => ({ universe, points: [], collectedAt: null, updatedAt: null, missing: period.days, error: "수급 자료를 읽거나 검증할 수 없습니다." })));
    const [publishedBreadth, [liquidity, kofia]] = await Promise.all([breadthPublication, liquidityPublications]);
    const breadth = publishedBreadth?.asOf === period.end && Date.parse(publishedBreadth.fetchedAt) <= now.getTime()
      ? publishedBreadth : null;
    const derivatives = summarizeBriefingDerivatives(liquidity, period, now);
    const funding = summarizeBriefingFunding(kofia, liquidity, period.end, now);
    const report = { type, period, indices, sectors, flows, breadth, derivatives, funding, createdAt: now.toISOString() };
    return { ...report, closingInsights: summarizeClosingBriefing(report) };
}
