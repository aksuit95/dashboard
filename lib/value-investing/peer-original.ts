import fs from "node:fs/promises";
import path from "node:path";
import { dartFetch, extractDocuments } from "@/lib/events/dart-earnings";
import { atomicJson } from "@/lib/financials/source";

const cache = path.join(process.cwd(), "tmp", "value-investing", "peer-original-v1");

export async function readSavedPeerOriginal(receipt: string) {
  if (!/^\d{14}$/.test(receipt)) return undefined;
  try {
    const value = JSON.parse(await fs.readFile(path.join(cache, receipt + ".json"), "utf8"));
    return mainDocument(Buffer.from(value, "base64"));
  } catch { return undefined; }
}

export async function loadPeerOriginal(receipt: string, key: string): Promise<string> {
  if (!/^\d{14}$/.test(receipt)) throw new Error("DART 원문 접수번호 형식 오류");
  const file = path.join(cache, receipt + ".json");
  let encoded: string;
  try { encoded = JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    const response = await dartFetch("document.xml", { rcept_no: receipt }, key);
    const bytes = Buffer.from(await response.arrayBuffer());
    const xml = mainDocument(bytes);
    await atomicJson(file, bytes.toString("base64"));
    return xml;
  }
  return mainDocument(Buffer.from(encoded, "base64"));
}

function mainDocument(bytes: Buffer) {
  const xml = extractDocuments(bytes, 40_000_000).find(doc => /<DOCUMENT-NAME\b[^>]*>(?:사업|반기|분기)보고서<\/DOCUMENT-NAME>/.test(doc));
  if (!xml) throw new Error("DART 정기보고서 원문 미확인");
  return xml;
}
