import fs from "node:fs";
import { collectFinancials, enrichFinancialAccounts, reclassifySavedFinancials } from "@/lib/financials/source";
import { collectValueBoard } from "@/lib/value-investing/board";
for (const name of [".env.local", ".env"]) if (fs.existsSync(name)) process.loadEnvFile(name);
const codesArg = process.argv.find(a => a.startsWith("--codes="));
const codes = codesArg?.slice(8).split(",");
const limitArg = process.argv.find(a => a.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.slice(8)) : undefined;
if (limit != null && (!Number.isInteger(limit) || limit < 1 || limit > 210)) throw new Error("--limit는 1~210 정수여야 합니다.");
const periodArg = process.argv.find(a => a.startsWith("--period="));
const periodMatch = periodArg?.match(/^--period=(\d{4})Q([1-4])$/);
if (periodArg && !periodMatch) throw new Error("--period는 2026Q3 형식이어야 합니다.");
const period = periodMatch ? { year: Number(periodMatch[1]), quarter: Number(periodMatch[2]) as 1 | 2 | 3 | 4 } : undefined;
const universeArg = process.argv.find(a => a.startsWith("--universe="))?.slice(11) ?? "kospi200";
if (universeArg !== "kospi200" && universeArg !== "kosdaq150") throw new Error("--universe는 kospi200 또는 kosdaq150이어야 합니다.");
const enrich = process.argv.includes("--enrich");
const reclassify = process.argv.includes("--reclassify");
const retryFailed = process.argv.includes("--retry-failed");
const skipResearch = process.argv.includes("--skip-research");
if (universeArg !== "kospi200" && (enrich || reclassify)) throw new Error("코스닥150은 전체 수집으로 보강하세요.");
const work = enrich ? enrichFinancialAccounts().then(r => { if (r.failed) process.exitCode = 1; return r.publication; }) : reclassify ? reclassifySavedFinancials() : collectFinancials({ universe: universeArg, refresh: process.argv.includes("--refresh"), retryFailed, codes, limit, period, onProgress: console.log });
work.then(async p => {
  console.log(`재무 데이터 저장 완료: ${p.companies.filter(c => c.reports.length).length}/${p.companies.length}개 기업 · ${universeArg}`);
  const errors = p.companies.filter(c => c.errors.length);
  if (errors.length) console.log(`미완료·확인 필요: ${errors.length}개 기업. 기존 성공 자료는 유지됩니다. --retry-failed로 재시도할 수 있습니다.`);
  const hasReports = p.companies.some(c => c.reports.length);
  if (!hasReports || errors.length) process.exitCode = 1;
  if (!hasReports || enrich || reclassify || retryFailed || codes || limit != null || period) return;

  const screens = [
    { index: universeArg, name: universeArg === "kospi200" ? "코스피200" : "코스닥150" },
    ...(!skipResearch ? [{ index: undefined, name: "담당 업종" }] : []),
  ] as const;
  for (const { index, name } of screens) {
    try {
      console.log(`가치투자 스크리너 ${name} 갱신 시작`);
      const board = await collectValueBoard(new Date(), console.log, index);
      const missing = board.stocks.filter(({ company, data }) => !data.market || (!company.valuationExcluded && !data.reports.length));
      console.log(`가치투자 스크리너 ${name} 저장 완료 · ${board.stocks.length}종목 · KRX ${board.marketDate} · 시세 또는 재무 결측 ${missing.length}종목`);
      if (missing.length) process.exitCode = 1;
    } catch (error) {
      console.error(`가치투자 스크리너 ${name} 갱신 실패 · ${error instanceof Error ? error.message : "수집 오류"}`);
      process.exitCode = 1;
    }
  }
}).catch((e: unknown) => { console.error(e instanceof Error ? e.message : "재무 수집 실패"); process.exitCode = 1; });
