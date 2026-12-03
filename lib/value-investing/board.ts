import fs from "node:fs/promises";
import path from "node:path";
import { atomicJson, financialPath, readFinancialPublication } from "@/lib/financials/source";
import { valueUniverse, type ValueUniverse } from "@/config/value-investing";
import { minerviniUniverses } from "@/config/minervini";
import { needsOperatingReceiptOriginal, normalizeApiReport, normalizeArchivedReport } from "./dart-api";
import { collectPeerUniverse } from "./dart-peers";
import { collectIndexCompanies } from "./index-board";
import { collectCompanies, createValueMarketCollector } from "./market";
import { shiftUp, type ValueBoard, type ValuePublication, type ValueReport } from "./model";
import { loadPeerOriginal, readSavedPeerOriginal } from "./peer-original";
import { collectRate, collectValuePublication, readValuePublication, validateValuePublication, valueMarketDate } from "./source";

const file = (universe?: ValueUniverse) => path.join(process.cwd(), "data", "value-investing", universe ? `${universe}.json` : "board.json");
const missingClose = "요청 기준일의 KRX 15:30 종가를 확인하지 못했습니다.";

export async function readValueBoard(index?: ValueUniverse): Promise<ValueBoard | null> {
  let board: ValueBoard;
  try { board = JSON.parse(await fs.readFile(file(index), "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  const universe = new Map(valueUniverse.map(item => [item.code, item.sector]));
  const hasMembership = index ? board.membership?.universe === index && /^\d{4}-\d{2}-\d{2}$/.test(board.membership.date) &&
    board.membership.date <= board.marketDate && ["KRX", "KRX_ARCHIVE_NAVER_MATCH"].includes(board.membership.source) &&
    board.stocks?.length >= minerviniUniverses[index].minSize && board.stocks.length <= minerviniUniverses[index].maxSize : !board.membership;
  if (board.version !== 1 || !Number.isFinite(Date.parse(board.publishedAt)) || !Array.isArray(board.stocks) || !board.stocks.length ||
    !hasMembership ||
    new Set(board.stocks.map(s => s.company.code)).size !== board.stocks.length ||
    board.stocks.some(({ company, data }) => (index
      ? !/^[0-9A-Z]{6}$/.test(company.code) || company.market !== minerviniUniverses[index].market || !company.sector ||
        (company.valuationExcluded != null && !["금융업", "리츠"].includes(company.valuationExcluded))
      : universe.get(company.code) !== company.sector) || !company.name ||
      !["KOSPI", "KOSDAQ"].includes(company.market) || !/^\d{4}-\d{2}-\d{2}$/.test(company.listedOn) || data.marketDate !== board.marketDate) ||
    (board.rate && (board.rate.date !== board.marketDate || !Number.isFinite(board.rate.percent)))) throw new Error("가치투자 스크리너 저장 자료 검증 실패");
  for (const { company, data } of board.stocks) validateValuePublication(data, company.code);
  return board;
}

export async function refreshValueBoardPrices(now = new Date(), index?: ValueUniverse): Promise<ValueBoard> {
  const previous = await readValueBoard(index);
  if (!previous) throw new Error("갱신할 가치투자 저장본이 없습니다.");
  const marketDate = valueMarketDate(now);
  const [collectPrices, rate] = await Promise.all([
    createValueMarketCollector(marketDate, previous.stocks.map(({ company }) => company)),
    previous.rate?.date === marketDate ? previous.rate : collectRate(marketDate).catch(() => null),
  ]);
  const publishedAt = new Date().toISOString();
  const stocks: ValueBoard["stocks"] = [];
  for (let offset = 0; offset < previous.stocks.length; offset += 6) {
    stocks.push(...await Promise.all(previous.stocks.slice(offset, offset + 6).map(async ({ company, data }) => {
      const { market } = await collectPrices(company, [], data);
      const warnings = data.warnings.filter(warning => warning !== missingClose);
      if (!market) warnings.push(missingClose);
      return { company, data: validateValuePublication({ ...data, market, marketDate, rate, publishedAt, warnings }, company.code) };
    })));
  }
  const board = { ...previous, publishedAt, marketDate, rate, stocks };
  await atomicJson(file(index), board);
  return board;
}

export async function collectValueBoard(now = new Date(), onProgress: (message: string) => void = () => {}, index?: ValueUniverse, cachedDart = false) {
  const dartKey = process.env.DART_API_KEY?.trim();
  if (!dartKey) throw new Error("DART_API_KEY 설정이 필요합니다.");
  const previous = await readValueBoard(index);
  const oldStocks = new Map(previous?.stocks.map(item => [item.company.code, item.data]));
  const marketDate = valueMarketDate(now);
  const indexData = index ? await collectIndexCompanies(marketDate, index) : null;
  if (indexData) onProgress(`${indexData.membership.date} KRX ${minerviniUniverses[indexData.membership.universe].name} 구성 ${indexData.companies.length}종목 대조 완료`);
  const companies = indexData?.companies ?? await collectCompanies(marketDate, previous);
  if (!companies.length) throw new Error("KRX 보통주 비교 목록을 확인할 수 없습니다.");
  const [collectPrices, peers, audited, rate, previousResearch, officialArchive] = await Promise.all([
    createValueMarketCollector(marketDate, companies),
    collectPeerUniverse(now, onProgress, indexData?.companies.filter(company => !company.valuationExcluded).map(company => company.code), cachedDart),
    index ? readValuePublication().catch(() => null) : collectValuePublication(now, onProgress).catch(async (error: unknown) => {
      onProgress(error instanceof Error ? "시프트업 원문 갱신 · " + error.message : "시프트업 원문 갱신 실패");
      return readValuePublication();
    }),
    previous?.rate?.date === marketDate ? previous.rate : collectRate(marketDate).catch(() => null),
    index ? readValueBoard().catch(() => null) : null,
    index ? readFinancialPublication(financialPath(index)).catch(() => null) : null,
  ]);
  const researchStocks = new Map(previousResearch?.stocks.map(item => [item.company.code, item.data]));
  const archiveStocks = new Map(officialArchive?.companies.map(item => [item.code, item]));
  const stocks: ValueBoard["stocks"] = [];
  for (let i = 0; i < companies.length; i += 6) {
    stocks.push(...await Promise.all(companies.slice(i, i + 6).map(async company => {
      const existing = oldStocks.get(company.code) ?? researchStocks.get(company.code) ?? null;
      const source = peers.get(company.code);
      const warnings = cachedDart ? [] : [...(source?.errors ?? [])];
      let reports: ValueReport[] = [];
      if (company.code === shiftUp.code) {
        reports = audited?.reports ?? existing?.reports ?? [];
        if (!audited || (!index && audited.marketDate !== marketDate)) warnings.push("시프트업 DART 원문 갱신 결과를 확인해 주세요.");
      } else if (source) {
        const ordered = [...source.filings].sort((a, b) => b.year - a.year || b.quarter - a.quarter);
        const noteReceipts = new Set((["CFS", "OFS"] as const).flatMap(scope => {
          const available = ordered.filter(filing => filing.statements[scope]);
          const latest = available[0];
          return [latest?.receipt, available.find(filing => filing.quarter === 4)?.receipt,
            available.find(filing => latest && filing.year === latest.year - 1 && filing.quarter === latest.quarter)?.receipt];
        }));
        for (const filing of ordered) {
          const enrichNotes = noteReceipts.has(filing.receipt);
          let xml: string | undefined;
          if (enrichNotes || Object.values(filing.statements).some(rows => rows && needsOperatingReceiptOriginal(rows))) {
            try { xml = cachedDart ? await readSavedPeerOriginal(filing.receipt) : await loadPeerOriginal(filing.receipt, dartKey); }
            catch { warnings.push("일부 공시 원문 확인 실패"); }
          }
          for (const scope of ["CFS", "OFS"] as const) {
            const rows = filing.statements[scope];
            if (!rows) continue;
            try {
              reports.push(normalizeApiReport(rows, source.corpCode, filing.year, filing.quarter, scope, now, xml ? { xml, enrichNotes } : undefined));
            }
            catch (error) { warnings.push(error instanceof Error ? error.message : "재무제표 정규화 실패"); }
          }
        }
        if (source.errors.length) {
          for (const report of existing?.reports ?? []) {
            const sameReceipt = source.filings.some(filing => filing.receipt === report.receipt);
            if ((!source.filings.length || sameReceipt) && !reports.some(r => r.scope === report.scope && r.end === report.end)) reports.push(report);
          }
        }
      }
      const archive = archiveStocks.get(company.code);
      if (!company.valuationExcluded && archive?.corpCode && (!source?.corpCode || source.corpCode === archive.corpCode)) {
        for (const saved of [...archive.reports].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd)).slice(0, 8)) {
          if (reports.some(report => report.scope === saved.scope && report.end === saved.periodEnd)) continue;
          const latest = source?.filings.find(filing => filing.year === saved.year && filing.quarter === saved.quarter);
          if (latest && latest.receipt !== saved.receipt) continue;
          try {
            reports.push(normalizeArchivedReport(saved, archive.corpCode, now, await readSavedPeerOriginal(saved.receipt)));
          } catch { /* A saved filing with unusable evidence remains missing. */ }
        }
      }
      if (!reports.length && !company.valuationExcluded) warnings.push("비교할 DART 재무제표를 확인하지 못했습니다.");
      const { market, periodQuotes } = await collectPrices(company, reports, existing ?? (company.code === shiftUp.code ? audited : null));
      if (!market) warnings.push(missingClose);
      const data: ValuePublication = { version: 1, code: company.code, publishedAt: new Date().toISOString(),
        reports: reports.sort((a, b) => a.end.localeCompare(b.end) || a.scope.localeCompare(b.scope)),
        market, marketDate, periodQuotes, rate, warnings: [...new Set(warnings)] };
      return { company, data: validateValuePublication(data, company.code) };
    })));
    onProgress(`KRX 정규장 교차대조 ${stocks.length}/${companies.length}종목`);
  }
  if (!stocks.some(({ data }) => data.reports.length)) throw new Error("게시 가능한 DART 재무제표가 없습니다.");
  const board: ValueBoard = { version: 1, publishedAt: new Date().toISOString(), marketDate, rate, stocks,
    ...(indexData && { membership: indexData.membership }) };
  await atomicJson(file(index), board);
  return board;
}
