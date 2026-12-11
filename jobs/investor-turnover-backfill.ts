import { atomicJson } from "@/lib/atomic-json";
import { readInvestorPublication, investorPublicationPath, validateInvestorPublication } from "@/lib/sources/investor-flow-publication";
import { appendInvestorTurnover, refreshInvestorTurnover, type MarketFlowWithTurnover } from "@/lib/sources/investor-flow-toss";

async function main() {
  const [mode, date, url, kospi, kosdaq] = process.argv.slice(2);
  const sourceUrl = mode && url ? URL.parse(url) : null;
  if (mode && (mode !== "--verified-krx-report" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !sourceUrl || sourceUrl.protocol !== "https:" || sourceUrl.username || sourceUrl.password ||
      ![kospi, kosdaq].every(value => /^\d+$/.test(value ?? "")))) {
    throw new Error("사용법: --verified-krx-report YYYY-MM-DD 출처URL 코스피거래대금원 코스닥거래대금원");
  }
  const publication = await readInvestorPublication();
  if (!publication) throw new Error("저장된 수급 스냅샷이 없습니다.");
  for (const [universe, market, amount] of [["kospi200", "KOSPI", kospi], ["kosdaq150", "KOSDAQ", kosdaq]] as const) {
    const row = publication.snapshots.filter(s => s.universe === universe && s.view === "index" && s.toss && (!date || s.as_of === date))
      .sort((a, b) => b.as_of.localeCompare(a.as_of))[0];
    if (!row?.toss) throw new Error(`${universe} 저장된 시장 수급이 없습니다.`);
    const data = JSON.parse(row.toss) as MarketFlowWithTurnover;
    if (data.market !== market) throw new Error(`${universe} 시장 구분 불일치`);
    const updated = sourceUrl
      ? appendInvestorTurnover(data, { date, value: Number(amount), source: "KRX_CLOSE_REPORT", sourceUrl: sourceUrl.href })
      : await refreshInvestorTurnover(data, JSON.parse(row.board));
    if (updated.turnoverError) throw new Error(updated.turnoverError);
    row.toss = JSON.stringify(updated);
    console.log(`${market} ${row.as_of}: ${updated.turnover?.at(-1)?.value.toLocaleString()}원`);
  }
  await atomicJson(investorPublicationPath, validateInvestorPublication(publication));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
