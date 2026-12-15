import fs from "node:fs/promises";
import { classifyFinancial } from "@/lib/financials/parse";
import { financialPath, readFinancialPublication } from "@/lib/financials/source";
import { indexParams, parseMemberCodes, type InvestorBoard } from "@/lib/sources/investor-flow";
import { readInvestorPublication } from "@/lib/sources/investor-flow-publication";
import { krxClient } from "@/lib/sources/krx-client";
import { requestKrxOpenApi } from "@/lib/sources/krx-openapi";
import { fetchIndexMembers } from "@/lib/sources/minervini";
import { krxCloseTime } from "@/config/market-calendar";
import { minerviniUniverses } from "@/config/minervini";
import type { ValueUniverse } from "@/config/value-investing";
import { parseRadarSecurities, type RadarSecurity } from "@/lib/stock-radar/krx";
import type { ValueBoard, ValueCompany } from "./model";

type Membership = NonNullable<ValueBoard["membership"]>;

export async function indexMembers(asOf: string, universe: ValueUniverse): Promise<{ codes: Set<string>; membership: Membership }> {
  // The short-selling publication stores the KRX constituents for each trading day.
  const file = universe === "kospi200" ? "data/constituents.json" : "data/short-selling-kosdaq150/constituents.json";
  try {
    const archive = JSON.parse(await fs.readFile(file, "utf8"));
    if (archive.universe === universe && archive.as_of === asOf && archive.is_sample === false &&
        archive.membership_basis === "point_in_time" && archive.price_basis?.exchange === "KRX") {
      const day = archive.rows.at(-1);
      if (day?.date === asOf) {
        const codes = parseMemberCodes({ output: day.codes.map((code: string) => ({ ISU_SRT_CD: code })) }, universe);
        return { codes, membership: { universe, date: asOf, source: "KRX" } };
      }
    }
  } catch { /* Verify directly with KRX when the archive is missing or invalid. */ }
  const { indIdx, indIdx2 } = indexParams[universe];
  try {
    const data = await krxClient.query("MDCSTAT00601", { indIdx, indIdx2, trdDd: asOf.replaceAll("-", "") });
    return { codes: parseMemberCodes(data, universe), membership: { universe, date: asOf, source: "KRX" } };
  } catch {
    const [saved, current] = await Promise.all([readInvestorPublication(), fetchIndexMembers(universe)]);
    for (const snapshot of saved?.snapshots.filter(item => item.as_of <= asOf && item.universe === universe && item.view === "stocks")
      .sort((a, b) => b.as_of.localeCompare(a.as_of)) ?? []) {
      const board = JSON.parse(snapshot.board) as InvestorBoard;
      if (snapshot.error || board.stockScope !== "INDEX_CONSTITUENTS_AS_OF" || !board.equity ||
        board.equity.memberCount !== board.equity.stocks.length || !["KRX_OPEN_API", "KRX_WEB"].includes(board.quoteSource ?? "")) continue;
      const codes = parseMemberCodes({ output: board.equity.stocks.map(stock => ({ ISU_SRT_CD: stock.code })) }, universe);
      if (codes.size === current.length && current.every(stock => codes.has(stock.code))) {
        return { codes, membership: { universe, date: snapshot.as_of, source: "KRX_ARCHIVE_NAVER_MATCH" } };
      }
      break;
    }
    throw new Error(`현재 ${minerviniUniverses[universe].name} 구성종목을 한국거래소 자료와 대조하지 못했습니다.`);
  }
}

async function indexSecurities(asOf: string, codes: Set<string>, market: RadarSecurity["market"]) {
  const service = market === "KOSPI" ? "sto/stk_isu_base_info" : "sto/ksq_isu_base_info";
  let incomplete: RadarSecurity[] = [];
  for (let offset = 0; offset <= 7; offset++) {
    const date = new Date(Date.parse(asOf) - offset * 86_400_000).toISOString().slice(0, 10);
    if (!krxCloseTime(date)) continue;
    try {
      const raw = await requestKrxOpenApi(service, date.replaceAll("-", ""));
      const matches = parseRadarSecurities(raw, market, date).filter(security => codes.has(security.code));
      if (matches.length === codes.size) return matches;
      if (matches.length > incomplete.length) incomplete = matches;
    } catch { /* Use a dated KRX listing whose identity is verified for every member. */ }
  }
  throw new Error(`KRX 상장 종목 정보 확인 실패 (${incomplete.length}/${codes.size})`);
}

async function companySectors(asOf: string, universe: ValueUniverse) {
  type Sectors = { snapshots?: Partial<Record<ValueUniverse, Record<string, { rows: { code: string; sector: string; industry: string }[] }>>> };
  try {
    const saved = JSON.parse(await fs.readFile("data/sectors/board.json", "utf8")) as Sectors;
    const snapshots = saved.snapshots?.[universe] ?? {};
    const date = Object.keys(snapshots).filter(day => day <= asOf).sort().at(-1);
    return new Map(date ? snapshots[date].rows.map(row => [row.code, row]) : []);
  } catch { return new Map<string, { code: string; sector: string; industry: string }>(); }
}

export async function collectIndexCompanies(asOf: string, universe: ValueUniverse, members?: Awaited<ReturnType<typeof indexMembers>>) {
  const { codes, membership } = members ?? await indexMembers(asOf, universe);
  const [securities, sectors, financials] = await Promise.all([
    indexSecurities(asOf, codes, minerviniUniverses[universe].market), companySectors(asOf, universe),
    readFinancialPublication(financialPath(universe)).catch(() => null),
  ]);
  const classifications = new Map(financials?.companies.map(company => [company.code, company]));
  const companies: ValueCompany[] = securities.map(security => {
    const known = classifications.get(security.code), sector = sectors.get(security.code);
    const valuationExcluded = /리츠(?:$|\s)/.test(security.name) ? "리츠" : known?.financial === true ||
      (known?.industryCode && classifyFinancial(known.industryCode, sector?.industry ?? known.industry) === true) ? "금융업" : undefined;
    return { ...security, sector: sector?.sector || known?.industry || "업종 미확인", ...(valuationExcluded && { valuationExcluded }) };
  });
  return { companies, membership };
}
