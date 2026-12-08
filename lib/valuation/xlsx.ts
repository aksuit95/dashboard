import fs from "node:fs/promises";
import path from "node:path";
import { parseValuationSheets, type SourceSheet } from "./parse";

const maxWorkbookBytes = 20 * 1024 * 1024;

export async function readStableWorkbook<T>(file: string, parse: (buffer: ArrayBuffer, name: string, savedAt: string) => T | Promise<T>): Promise<T> {
  const before = await fs.stat(file);
  if (before.size > maxWorkbookBytes) throw new Error("엑셀 파일은 20MB 이하여야 합니다.");
  const bytes = await fs.readFile(file);
  if (bytes.length > maxWorkbookBytes) throw new Error("엑셀 파일은 20MB 이하여야 합니다.");
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const data = await parse(buffer, path.basename(file), before.mtime.toISOString());
  const after = await fs.stat(file);
  if (before.mtimeMs !== after.mtimeMs || before.size !== after.size || bytes.length !== after.size) {
    throw new Error("내보내는 도중 엑셀이 변경됐습니다. 저장 완료 후 다시 실행해 주세요.");
  }
  return data;
}

export async function readWorkbookSheets(buffer: ArrayBuffer) {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheets: SourceSheet[] = [];
  workbook.eachSheet((sheet) => {
    if (sheet.rowCount > 100_000 || sheet.columnCount > 1_000) throw new Error("엑셀 조회 범위가 너무 큽니다. 밸류에이션 조회표만 포함한 파일을 연결해 주세요.");
    const rows: unknown[][] = [];
    sheet.eachRow({ includeEmpty: true }, (row) => {
      const values: unknown[] = [];
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        const value = cell.value;
        values[col - 1] = value && typeof value === "object" && "formula" in value ? value.result : value;
      });
      rows.push(values);
    });
    sheets.push({ name: sheet.name, rows });
  });
  return sheets;
}

export async function readValuationWorkbook(buffer: ArrayBuffer, name: string, savedAt: string, indexCode = "IKS200") {
  return parseValuationSheets(await readWorkbookSheets(buffer), name, savedAt, undefined, indexCode);
}
