import fs from "node:fs/promises";
import { atomicJson } from "@/lib/atomic-json";
import path from "node:path";
import { readStableWorkbook, readWorkbookSheets } from "./xlsx";
import { parseStockValuation, type StockValuationSnapshot } from "./stocks";
import { addStockSnapshot, type StockHistory } from "./stock-history";
import { resolveHistoryDates, type SessionPublication } from "./stock-history-dates";

async function saveHistory(output: string, data: StockValuationSnapshot["data"], indexCode: string) {
  if (!data.sourceUpdatedAt) return;
  const historyPath = path.join(path.dirname(output), indexCode === "IKQ150" ? "kosdaq150-stock-history.json" : "stock-history.json");
  let history: StockHistory = { schemaVersion: 1, records: {} };
  try { history = JSON.parse(await fs.readFile(historyPath, "utf8")) as StockHistory; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (history.schemaVersion !== 1 || !history.records) throw new Error("개별종목 이력 JSON 형식 오류");
  let publication: SessionPublication = {};
  try { publication = JSON.parse(await fs.readFile(path.resolve('data/sectors/board.json'), 'utf8')) as SessionPublication; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  await atomicJson(historyPath, resolveHistoryDates(addStockSnapshot(history, data), publication), { trailingNewline: false });
}

export async function exportStockValuation(input: string, output: string, now = new Date(), indexCode = "IKS200") {
  const data = await readStableWorkbook(input, async (buffer, name, savedAt) =>
    parseStockValuation(await readWorkbookSheets(buffer), name, savedAt, indexCode));
  let previous: StockValuationSnapshot | null = null;
  try { previous = JSON.parse(await fs.readFile(output, "utf8")) as StockValuationSnapshot; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (previous) {
    if (previous.schemaVersion !== 1 || !previous.data?.stocks?.length || !previous.data.metrics?.length) throw new Error("기존 개별종목 JSON 형식이 올바르지 않습니다.");
    if (data.compositionDate < previous.data.compositionDate) throw new Error("종목 구성 기준일이 이전보다 과거입니다. 기존 JSON을 유지합니다.");
    for (const metric of previous.data.metrics) {
      if (!data.metrics.some(next => next.id === metric.id)) throw new Error(`${metric.id} 항목이 누락됐습니다. 기존 JSON을 유지합니다.`);
    }
    if (data.compositionDate === previous.data.compositionDate && previous.data.stocks.some(stock => !data.stocks.some(next => next.code === stock.code))) throw new Error("동일 구성일의 종목이 누락됐습니다. 기존 JSON을 유지합니다.");
    if (JSON.stringify(previous.data) === JSON.stringify(data)) {
      await saveHistory(output, data, indexCode);
      return { changed: false, snapshot: previous };
    }
  }
  const snapshot: StockValuationSnapshot = { schemaVersion: 1, exportedAt: now.toISOString(), data };
  await saveHistory(output, data, indexCode);
  await atomicJson(output, snapshot, { indent: 2 });
  return { changed: true, snapshot };
}
