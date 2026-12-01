import fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { localDate } from "@/lib/market/market-hours";
import {
  collectMarketFunds, collectMarginLoans, collectFundBalance, collectFundFlows, dateBefore,
  kofiaPublishedAmountUnit, kofiaReleaseWindow, preserveFinerKofiaAmounts, type Dated,
} from "@/lib/sources/market-liquidity-kofia";
import {
  kofiaPublicationPath, readBaseLiquidityPublication, readKofiaPublication, validateKofiaPublication,
  type KofiaPublication, type PublishedSeries,
} from "@/lib/sources/market-liquidity-publication";

export async function refreshKofiaPublication(now: Date, retry: boolean, base?: KofiaPublication | null) {
  const saved = await readKofiaPublication();
  const previous = saved ?? (base === undefined ? await readBaseLiquidityPublication() : base);
  const release = kofiaReleaseWindow(now);
  const through = localDate(now.getTime());
  const fundFrom = dateBefore(through, 400), balanceFrom = dateBefore(through, 100);
  const unit = kofiaPublishedAmountUnit;

  async function refresh<T extends Dated>(name: string, from: string, collect: () => Promise<T[]>, old?: PublishedSeries<T>): Promise<PublishedSeries<T>> {
    if (retry && release && old?.check && !old.check.error && Date.parse(old.check.at) >= release.cutoff &&
        old.value.at(-1)!.date >= release.expected) {
      console.log(`${name}: ${old.value.at(-1)!.date} · 예정 회차 확인 완료`);
      return old;
    }

    let reason = "";
    let incoming: T[] | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const rows = await collect();
        if (!rows.length || (old && rows.at(-1)!.date < old.value.at(-1)!.date)) throw new Error("원본 최신 기준일이 저장 날짜보다 이전입니다.");
        incoming = rows;
        break;
      } catch (error) {
        reason = error instanceof Error ? error.message : "응답 오류";
        if (attempt === 0) await delay(1_500);
      }
    }
    const at = new Date().toISOString();
    if (!incoming) {
      if (!old) throw new Error(`${name} 초기 수집 실패 · ${reason}`);
      const error = `${name} 수집 실패 · ${reason} · ${old.value.at(-1)!.date} 자료 표시`;
      console.error(error);
      process.exitCode = 1;
      return { ...old, check: { at, error } };
    }

    const points = new Map((old?.value ?? []).filter(row => row.date >= from).map(row => [row.date, row]));
    for (const row of preserveFinerKofiaAmounts(incoming, old?.value ?? [])) points.set(row.date, row);
    const value = [...points.values()].sort((a, b) => a.date.localeCompare(b.date));
    const latest = value.at(-1)!.date;
    const error = release && latest < release.expected ? `${name} · FreeSIS ${release.expected} 자료 미확인 · ${latest} 자료 표시` : null;
    const collectedAt = old && JSON.stringify(old.value) === JSON.stringify(value) ? old.collectedAt : at;
    if (error) {
      console.error(error);
      process.exitCode = 1;
    } else {
      console.log(`${name}: ${latest} · ${value.length}건`);
    }
    return { value, collectedAt, check: { at, error } };
  }

  const [balance, loans, including, excluding, principal, nav] = await Promise.all([
    refresh("투자자예탁금", fundFrom, () => collectMarketFunds(fundFrom, through, unit), previous?.balance),
    refresh("신용융자", fundFrom, () => collectMarginLoans(fundFrom, through, unit), previous?.loans),
    refresh("주식형 순설정액", fundFrom, () => collectFundFlows(fundFrom, through, true, unit), previous?.including),
    refresh("주식형 순설정액 ETF 제외", fundFrom, () => collectFundFlows(fundFrom, through, false, unit), previous?.excluding),
    refresh("주식형 설정원본", balanceFrom, () => collectFundBalance(balanceFrom, through, "principal", unit), previous?.principal),
    refresh("주식형 순자산", balanceFrom, () => collectFundBalance(balanceFrom, through, "nav", unit), previous?.nav),
  ]);
  const data = validateKofiaPublication({ version: 1, balance, loans, including, excluding, principal, nav });
  if (JSON.stringify(saved) !== JSON.stringify(data)) {
    const temporary = `${kofiaPublicationPath}.${process.pid}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(data) + "\n", { flag: "wx" });
      await fs.rename(temporary, kofiaPublicationPath);
    } finally {
      await fs.unlink(temporary).catch(() => undefined);
    }
  }
  return data;
}
