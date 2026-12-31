import fs from "node:fs/promises";
import path from "node:path";
import { buildLocalBriefing, fillMissingBriefingData, writeBriefingFiles } from "@/lib/market/briefing-generation";
import { scheduledBriefings } from "@/lib/market/briefing-schedule";
import { briefingDirectories, deletedBriefingIds } from "@/lib/market/briefing-archive";

const root = process.cwd();
const { local: store, shared } = briefingDirectories(root);
const publisherRoot = path.join(root, "tmp", "briefing-publisher");
const publisherArchive = briefingDirectories(publisherRoot).shared;
type Report = Awaited<ReturnType<typeof buildLocalBriefing>>;

async function savedBriefing(id: string): Promise<Report | null> {
  for (const dir of [publisherArchive, shared, store]) {
    try {
      await fs.access(path.join(dir, `${id}.pdf`));
      const report = JSON.parse(await fs.readFile(path.join(dir, `${id}.json`), "utf8")) as Report;
      if (`${report.type}-${report.period.end}` !== id || !Array.isArray(report.flows)) throw new Error("저장된 브리핑 형식 오류");
      return report;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return null;
}

async function main() {
  const now = new Date();
  const schedule = scheduledBriefings(now);
  if (!schedule.length) { console.log("거래일 마감 이후가 아니므로 생성하지 않습니다."); return; }
  await fs.mkdir(store, { recursive: true });
  for (const entry of schedule) {
    const name = `${entry.type}-${entry.period.end}`;
    if ((await deletedBriefingIds(store, shared, publisherArchive)).has(name)) continue;
    try {
      const saved = await savedBriefing(name);
      if (saved && !saved.flows.some(flow => flow.error) && !saved.derivatives?.some(metric => metric.value === null)) {
        console.log(`${name}: 이미 생성됨`);
        continue;
      }
      const current = await buildLocalBriefing(entry.type, entry.period.end, root, now);
      const report = saved ? fillMissingBriefingData(saved, current) : current;
      if (!report) { console.log(`${name}: 추가 자료 없음`); continue; }
      const optionalDeadline = Date.parse(`${entry.period.end}T20:00:00+09:00`);
      if (!report.indices.some(x => x.error) && now.getTime() < optionalDeadline &&
        (report.sectors.some(x => x.error) || report.flows.some(x => x.error))) throw new Error("선택 자료 대기, 20시까지 재시도");
      if (await writeBriefingFiles(root, report, async () => !(await deletedBriefingIds(store, shared, publisherArchive)).has(name))) {
        console.log(`${name}: ${saved ? "누락 자료 보완 완료" : "자동 생성 완료"}`);
      }
    } catch (error) {
      console.error(`${name}: ${(error as Error).message}`);
      process.exitCode = 1;
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
