type Row = Record<string, unknown>;

export function readKrxRows(data: Row, key: string, message: string): Row[] {
  const rows = data?.[key];
  if (!Array.isArray(rows) || !rows.length || rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
    throw new Error(message);
  }
  return rows as Row[];
}
