import { deploymentRead } from "@/lib/deployment-read";
import { convertDart } from "@/lib/financials/dart-fx";
import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { krxCloseTime } from "@/config/market-calendar";
import { readMarketCaps } from "@/lib/valuation/market-caps";
import { atomicJson } from "@/lib/atomic-json";
import { financialPath, readFinancialPublication } from "@/lib/financials/source";
import { valueUniverse, type ValueUniverse } from "@/config/value-investing";
import { minerviniUniverseIds, minerviniUniverses } from "@/config/minervini";
import { needsOperatingReceiptOriginal, normalizeApiReport, normalizeArchivedReport } from "./dart-api";
import { collectPeerUniverse } from "./dart-peers";
import { collectIndexCompanies, indexMembers } from "./index-board";
import { collectCompanies, createValueMarketCollector } from "./market";
import { shiftUp, type ValueBoard, type ValuePublication, type ValueReport } from "./model";
import { loadPeerOriginal, readSavedPeerOriginal } from "./peer-original";
import { supplementSameValueFiling } from "./report-data";
import { collectRate, collectValuePublication, readValuePublication, validateValuePublication, valueMarketDate, verifiedQuote } from "./source";

const file = (universe?: ValueUniverse, completed = false) =>
  path.join(process.cwd(), "data", "value-investing", `${universe ?? "board"}${completed ? "-completed" : ""}.json`);
const missingClose = "요청 기준일의 KRX 15:30 종가를 확인하지 못했습니다.";

export async function readValueBoard(index?: ValueUniverse, completed = false): Promise<ValueBoard | null> {
  let board: ValueBoard;
  try { board = JSON.parse(await fs.readFile(file(index, completed), "utf8")); }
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

function isCompleted(board: ValueBoard | null): board is ValueBoard & { rate: NonNullable<ValueBoard["rate"]> } {
  return Boolean(board && board.rate?.date === board.marketDate &&
    board.stocks.every(({ data }) => data.market?.date === board.marketDate));
}

export const publishedValueBoard = deploymentRead(readValueBoard);

export async function readValueScreenBoard(index: ValueUniverse | undefined, marketDate: string | null, selected: boolean) {
  const current = await publishedValueBoard(index).catch(() => null);
  if (!selected || !marketDate || (isCompleted(current) && current.marketDate === marketDate)) {
    return { board: current, marketDate, previousSelection: false };
  }
  const saved = await publishedValueBoard(index, true).catch(() => null);
  const completed = [current, saved].filter(isCompleted).filter(board => board.marketDate <= marketDate)
    .sort((a, b) => b.marketDate.localeCompare(a.marketDate) || b.publishedAt.localeCompare(a.publishedAt))[0];
  return completed
    ? { board: completed, marketDate: completed.marketDate, previousSelection: true }
    : { board: current, marketDate, previousSelection: false };
}

async function saveValueBoard(index: ValueUniverse | undefined, board: ValueBoard, previous: ValueBoard | null) {
  // Keep the exact inputs to the most recent selection before replacing the live board.
  if (isCompleted(previous) && (previous.marketDate < board.marketDate || !isCompleted(board))) {
    const saved = await publishedValueBoard(index, true).catch(() => null);
    if (!isCompleted(saved) || saved.marketDate < previous.marketDate ||
        (saved.marketDate === previous.marketDate && saved.publishedAt < previous.publishedAt)) {
      await atomicJson(file(index, true), previous);
    }
  }
  await atomicJson(file(index), board);
}

export async function refreshValueBoardRates(now = new Date()) {
  const through = valueMarketDate(now);
  const rates = new Map<string, ReturnType<typeof collectRate>>();
  for (const index of [undefined, ...minerviniUniverseIds]) {
    const board = await readValueBoard(index);
    if (!board || board.rate || board.marketDate > through || !board.stocks.some(({ data }) => data.market)) continue;
    const date = board.marketDate;
    const requested = rates.get(date) ?? collectRate(date);
    rates.set(date, requested);
    const rate = await requested.catch(() => null);
    if (!rate) {
      console.log(index ?? "담당 업종", date, "국고채 수익률 갱신 대기");
      continue;
    }
    const publishedAt = new Date().toISOString();
    const stocks = board.stocks.map(({ company, data }) => ({ company,
      data: validateValuePublication({ ...data, rate, publishedAt }, company.code) }));
    await saveValueBoard(index, { ...board, rate, publishedAt, stocks }, board);
    console.log(index ?? "담당 업종", date, "국고채 수익률 반영", rate.percent);
  }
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
  await saveValueBoard(index, board, previous);
  return board;
}

export async function refreshValueBoardsFromMarketCaps(now = new Date()) {
  const marketDate = valueMarketDate(now);
  if (krxCloseTime(marketDate) !== "15:30") {
    console.log(marketDate + " 가치투자 15:30 정규장 종가 기준일 아님");
    return;
  }
  const caps = await readMarketCaps();
  if (caps?.asOf !== marketDate || caps.priceTime !== "15:30 KST" || !caps.securities) {
    throw new Error(marketDate + " 검증된 정규장 시총 자료 대기");
  }
  const existing = await Promise.all([undefined, ...minerviniUniverseIds].map(async index => {
    const board = await readValueBoard(index);
    if (!board || board.marketDate > marketDate) throw new Error("가치투자 저장본 누락 또는 기준일 역행");
    return { index, board };
  }));
  const rate = existing.find(({ board }) => board.rate?.date === marketDate)?.board.rate
    ?? await collectRate(marketDate).catch(() => null);
  const publishedAt = new Date().toISOString();
  const updates = existing.map(({ index, board }) => {
    let changed = board.marketDate !== marketDate || !isDeepStrictEqual(board.rate, rate);
    let verified = 0;
    const stocks = board.stocks.map(({ company, data }) => {
      const close = caps.closes[company.code], marketCap = caps.values[company.code];
      const quote = close && marketCap && caps.securities?.[company.code]?.market === company.market
        ? { date: marketDate, exchange: caps.exchange, priceTime: "15:30 KST" as const, source: caps.source,
            close, shares: marketCap / close, marketCap, fetchedAt: caps.fetchedAt }
        : null;
      const market = verifiedQuote(quote) ? quote : null;
      if (market) verified++;
      const warnings = data.warnings.filter(warning => warning !== missingClose);
      if (!market) warnings.push(missingClose);
      if (!isDeepStrictEqual(data.market, market) || !isDeepStrictEqual(data.rate, rate) || !isDeepStrictEqual(data.warnings, warnings)) changed = true;
      return { company, data: validateValuePublication({ ...data, market, marketDate, rate, publishedAt, warnings }, company.code) };
    });
    if (!verified || (verified !== board.stocks.length && (!index || board.membership?.date===marketDate))) throw new Error((index ?? "담당 업종") + " KRX 정규장 종가·시총 확인 실패");
    return { index, changed, verified, previous: board, board: { ...board, stocks, marketDate, rate, publishedAt } };
  });
  for (const update of updates) {
    if (update.changed) await saveValueBoard(update.index, update.board, update.previous);
    console.log(update.index ?? "담당 업종", marketDate, update.verified + "/" + update.board.stocks.length, update.changed ? "종가·시총 저장" : "저장본 유지");
  }
}

export async function syncValueMembership(now = new Date()) {
  const date = valueMarketDate(now);
  const failures: string[] = [];
  for (const index of minerviniUniverseIds) {
    try {
      const previous = await readValueBoard(index);
      if (!previous || previous.marketDate !== date) throw new Error(date + " 정규장 가격 갱신 대기");
      const members = await indexMembers(date, index);
      if (members.membership.date !== date) throw new Error(date + " 구성종목 확인 대기");
      if (previous.stocks.some(({company,data})=>members.codes.has(company.code) && !data.market))
        throw new Error("잔류 종목 종가·시총 누락");
      if (members.codes.size === previous.stocks.length && previous.stocks.every(({ company }) => members.codes.has(company.code))) {
        if (previous.membership?.date !== date) {
          await saveValueBoard(index, { ...previous, membership: members.membership, publishedAt: new Date().toISOString() }, previous);
        }
        console.log(index, date, "구성 동일", members.codes.size);
        continue;
      }
      await collectValueBoard(now, console.log, index, false, members);
    } catch (error) {
      failures.push(index + " " + (error as Error).message);
    }
  }
  if (failures.length) throw new Error(failures.join(" · "));
}

export async function collectValueBoard(now = new Date(), onProgress: (message: string) => void = () => {}, index?: ValueUniverse, cachedDart = false,
  rebalance?: Awaited<ReturnType<typeof indexMembers>>) {
  const dartKey = process.env.DART_API_KEY?.trim();
  if (!dartKey) throw new Error("DART_API_KEY 설정이 필요합니다.");
  const previous = await readValueBoard(index);
  const oldStocks = new Map(previous?.stocks.map(item => [item.company.code, item.data]));
  const marketDate = valueMarketDate(now);
  const indexData = index ? await collectIndexCompanies(marketDate, index, rebalance) : null;
  if (indexData) onProgress(`${indexData.membership.date} KRX ${minerviniUniverses[indexData.membership.universe].name} 구성 ${indexData.companies.length}종목 대조 완료`);
  const companies = indexData?.companies ?? await collectCompanies(marketDate, previous);
  if (!companies.length) throw new Error("KRX 보통주 비교 목록을 확인할 수 없습니다.");
  const caps = rebalance ? await readMarketCaps() : null;
  if (rebalance && (caps?.asOf !== marketDate || caps.priceTime !== "15:30 KST")) throw new Error("정규장 시총 기준일 불일치");
  const targets = companies.filter(company => !rebalance || !oldStocks.has(company.code));
  const [collectPrices, peers, audited, rate, previousResearch, officialArchive] = await Promise.all([
    createValueMarketCollector(marketDate, targets),
    collectPeerUniverse(now, onProgress, indexData ? targets.filter(company => !company.valuationExcluded).map(company => company.code) : undefined, cachedDart),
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
      const retained = oldStocks.get(company.code);
      if (rebalance && retained) return { company, data: retained };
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
              const converted = await convertDart(rows, filing.year, filing.quarter);
              if (converted.note) warnings.push(converted.note);
              reports.push(normalizeApiReport(converted.rows, source.corpCode, filing.year, filing.quarter, scope, now, !converted.note && xml ? { xml, enrichNotes } : undefined));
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
            if (saved.originalAccounts) warnings.push(...saved.warnings.filter(w=>w.startsWith("USD 원문")));
            reports.push(normalizeArchivedReport(saved, archive.corpCode, now, saved.originalAccounts ? undefined : await readSavedPeerOriginal(saved.receipt)));
          } catch { /* A saved filing with unusable evidence remains missing. */ }
        }
      }
      if (index && existing && !company.valuationExcluded && company.code !== shiftUp.code) {
        const saved = new Map(existing.reports.map(report => [`${report.scope}:${report.end}`, report]));
        reports = reports.map(report => {
          const evidence = saved.get(`${report.scope}:${report.end}`);
          saved.delete(`${report.scope}:${report.end}`);
          return evidence ? supplementSameValueFiling(report, evidence) : report;
        });
        for (const report of saved.values()) {
          const filing = source?.filings.find(item => item.year === report.year && item.quarter === report.quarter);
          if (filing && filing.receipt !== report.receipt) continue;
          reports.push(report);
        }
      }
      if (!reports.length && !company.valuationExcluded) warnings.push("비교할 DART 재무제표를 확인하지 못했습니다.");
      const prices = await collectPrices(company, reports, existing ?? (company.code === shiftUp.code ? audited : null));
      const { periodQuotes } = prices;
      let market = prices.market;
      if (caps) {
        const close = caps.closes[company.code], marketCap = caps.values[company.code];
        if (!close || !marketCap || caps.securities?.[company.code]?.market !== company.market ||
            (market && market.close !== close)) throw new Error(company.name + " 편입 종가 대조 실패");
        market = { date: marketDate, exchange: "KRX", priceTime: "15:30 KST", source: caps.source,
          close, marketCap, shares: marketCap / close, fetchedAt: caps.fetchedAt };
        if (!verifiedQuote(market)) throw new Error(company.name + " 편입 시총 검증 실패");
        if (!company.valuationExcluded && !reports.length) throw new Error(company.name + " 편입 재무자료 미확인");
      }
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
  await saveValueBoard(index, board, previous);
  return board;
}
