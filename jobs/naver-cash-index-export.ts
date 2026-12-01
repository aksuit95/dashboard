import fs from "node:fs/promises";
import path from "node:path";
import { krxCloseTime } from "@/config/market-calendar";
import { atomicJson } from "@/lib/financials/source";
import { reviewedCloseSession } from "@/lib/market/reviewed-close-session";
import { fetchNaverCashIndex, isKrxCashIndexSource, naverKrxIndexSource } from "@/lib/sources/naver-cash-index";

async function main() {
  const through = reviewedCloseSession();
  for (const market of ["KOSPI", "KOSDAQ"] as const) {
    const base = path.join(process.cwd(), "public", "data", "market-indicators-live", market.toLowerCase());
    const [old, meta] = await Promise.all([
      fs.readFile(base + ".json", "utf8").then(JSON.parse) as Promise<{ date: string; value: number }[]>,
      fs.readFile(base + ".meta.json", "utf8").then(JSON.parse),
    ]);
    const last = old.at(-1);
    if (!last || !isKrxCashIndexSource(meta.source) || last.date !== meta.asOf ||
        meta.basis !== "KRX 정규장 " + krxCloseTime(last.date) + " KST" || last.date > through) {
      throw new Error("기존 검증 지수 이력 확인 실패 · " + market);
    }
    if (last.date === through && meta.status === "ok") continue;
    const rows = await fetchNaverCashIndex(market, last.date, through);
    if (rows[0]?.date !== last.date || rows[0].close !== last.value) throw new Error("이전 KRX 종가 불일치 · " + market);
    const newPoints = rows.slice(1).map(row => ({ date: row.date, value: row.close }));
    const stamp = new Date().toISOString();
    await atomicJson(base + ".json", [...old, ...newPoints]);
    await atomicJson(base + ".meta.json", { status: "ok", source: naverKrxIndexSource,
      basis: "KRX 정규장 " + krxCloseTime(through) + " KST", asOf: through, fetchedAt: stamp, checkedAt: stamp, coverageStart: old[0].date });
    console.log(market, through, naverKrxIndexSource);
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : "지수 수집 실패"); process.exitCode = 1; });
