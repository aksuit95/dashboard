import { localDate } from "@/lib/market/market-hours";
import fs from "node:fs/promises";
import path from "node:path";
import { atomicJson } from "@/lib/atomic-json";
import { corpCodes, DartApiError, dartRequest } from "@/lib/financials/source";
import { dartFetch } from "@/lib/events/dart-earnings";
import { valueUniverse } from "@/config/value-investing";
import type { ApiAccount } from "./dart-api";
import { shiftUp, type Scope, type ValueReport } from "./model";

const root = path.join(process.cwd(), "tmp", "value-investing", "peer-dart-v1");
const periods = { "03": [1, "11013"], "06": [2, "11012"], "09": [3, "11014"], "12": [4, "11011"] } as const;
export type PeerFiling = { year: number; quarter: ValueReport["quarter"]; receipt: string; statements: Record<Scope, ApiAccount[] | null> };
export type PeerFilings = { corpCode: string; filings: PeerFiling[]; errors: string[] };
type CollectionOptions = { recentOnly?: boolean; cachedOnly?: boolean };

async function cachedJson<T>(file: string, fetchValue: () => Promise<T>, maxAgeMinutes = Infinity): Promise<T> {
  try {
    const [raw, stat] = await Promise.all([fs.readFile(file, "utf8"), fs.stat(file)]);
    const value = JSON.parse(raw) as T;
    const ageLimit = value == null ? Math.min(maxAgeMinutes, 180) : maxAgeMinutes;
    if (Date.now() - stat.mtimeMs < ageLimit * 60_000) return value;
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
  const data = await fetchValue();
  await atomicJson(file, data);
  return data;
}

export async function collectPeerFilings(code: string, corpCode: string, now: Date, key: string, options: CollectionOptions = {}): Promise<PeerFilings> {
  if (!/^\d{8}$/.test(corpCode)) throw new Error("DART 고유번호 미확인");
  const today = localDate(now.getTime()).replaceAll("-", "");
  const listFile = path.join(root, code, today + "-filings.json");
  const filings = await cachedJson(listFile, async () => {
    if (options.cachedOnly) throw new Error("저장된 DART 정기공시 목록 없음");
    const profile = await dartRequest("company.json", { corp_code: corpCode });
    if (profile.stock_code !== code || profile.acc_mt !== "12") throw new Error("DART 종목코드 또는 12월 결산 확인 실패");
    const startYear = Math.max(2024, Number(today.slice(0, 4)) - 3);
    const response = await dartFetch("list.json", { corp_code: corpCode, bgn_de: String(startYear) + "0101", end_de: today,
      pblntf_ty: "A", last_reprt_at: "Y", page_count: "100" }, key);
    const list = await response.json() as { status?: string; total_page?: number; list?: { corp_code: string; rcept_no: string; rcept_dt: string; report_nm: string }[] };
    if (list.status !== "000" || list.total_page !== 1 || !Array.isArray(list.list)) throw new Error("DART 정기공시 목록 미확인");
    return list.list.flatMap(filing => {
      const match = filing.report_nm.match(/(?:사업|반기|분기)보고서\s*\((\d{4})\.(03|06|09|12)\)$/);
      if (!match || Number(match[1]) < startYear) return [];
      if (filing.corp_code !== corpCode || !/^\d{14}$/.test(filing.rcept_no) ||
        filing.rcept_dt !== filing.rcept_no.slice(0, 8) || filing.rcept_dt > today) throw new Error("DART 공시 식별자 불일치");
      const [quarter, reportCode] = periods[match[2] as keyof typeof periods];
      return [{ year: Number(match[1]), quarter, receipt: filing.rcept_no, reportCode }];
    });
  }, options.cachedOnly ? Infinity : 15);
  const result: PeerFilings = { corpCode, filings: [], errors: [] };
  const selected = options.recentOnly ? [...filings].sort((a, b) => b.year - a.year || b.quarter - a.quarter).slice(0, 8) : filings;
  for (const { year, quarter, receipt, reportCode } of selected) {
    const statements = { CFS: null, OFS: null } as PeerFiling["statements"];
    for (const scope of ["CFS", "OFS"] as const) {
      try {
        statements[scope] = await cachedJson(path.join(root, code, receipt + "-" + scope + ".json"), async () => {
          if (options.cachedOnly) throw new Error("저장된 DART 계정 없음");
          try {
            const parameters = { corp_code: corpCode, bsns_year: String(year), reprt_code: reportCode, fs_div: scope };
            const data: Record<string, unknown> = options.recentOnly ? await (await dartFetch("fnlttSinglAcntAll.json", parameters, key)).json() :
              await dartRequest("fnlttSinglAcntAll.json", parameters);
            if (data.status !== "000") throw new DartApiError(String(data.status ?? "unknown"));
            if (!Array.isArray(data.list) || !data.list.length || data.list.some(row => row.rcept_no !== receipt ||
              row.corp_code !== corpCode || row.bsns_year !== String(year) || row.reprt_code !== reportCode ||
              (row.fs_div != null && row.fs_div !== scope))) throw new Error("DART 원문·계정 접수번호 또는 범위 불일치");
            return data.list as ApiAccount[];
          } catch (error) {
            if (error instanceof DartApiError && error.status === "013") return null;
            throw error;
          }
        });
      } catch (error) {
        result.errors.push(`${year}Q${quarter} ${scope} · ${error instanceof Error ? error.message : "재무제표 수집 실패"}`);
      }
    }
    result.filings.push({ year, quarter, receipt, statements });
  }
  return result;
}

export async function collectPeerUniverse(now: Date, onProgress: (message: string) => void, codes?: readonly string[], cachedOnly = false) {
  const key = process.env.DART_API_KEY?.trim();
  if (!key) throw new Error("DART_API_KEY 설정이 필요합니다.");
  const corporations = await corpCodes(false);
  const result = new Map<string, PeerFilings>();
  const peers = (codes ?? valueUniverse.map(company => company.code)).filter(code => code !== shiftUp.code);
  for (let i = 0; i < peers.length; i += 8) {
    await Promise.all(peers.slice(i, i + 8).map(async code => {
      let item: PeerFilings;
      try { item = await collectPeerFilings(code, corporations[code], now, key, { recentOnly: codes != null, cachedOnly }); }
      catch (error) { item = { corpCode: corporations[code] ?? "", filings: [], errors: [error instanceof Error ? error.message : "DART 수집 실패"] }; }
      result.set(code, item);
      const count = item.filings.reduce((total, filing) => total + Number(!!filing.statements.CFS) + Number(!!filing.statements.OFS), 0);
      onProgress(`${code} 재무 ${count}건 · 수집 오류 ${item.errors.length}건`);
    }));
  }
  return result;
}
