import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { briefingDirectories } from "./briefing-archive";
import { buildBriefing } from "./briefing-report";
import { summarizeClosingBriefing } from "./briefing-insights";
import { freshestBriefingMetric } from "./briefing-funding";

const run = promisify(execFile);
type Report = Awaited<ReturnType<typeof buildBriefing>>;

export async function buildLocalBriefing(type: Report["type"], date: string, root: string, now: Date) {
  const sources = [root, path.join(root, "tmp", "investor-flow-runner"), path.join(root, "tmp", "briefing-publisher")];
  const [report, ...fallbacks] = await Promise.all(sources.map(dir => buildBriefing(type, date, dir, now)));
  for (const key of ["indices", "sectors", "flows"] as const) {
    for (let i = 0; i < report[key].length; i++) {
      if (!report[key][i].error) continue;
      const available = fallbacks.map(candidate => candidate[key][i]).find(item => !item.error);
      if (available) Object.assign(report[key][i], available);
    }
  }
  report.breadth ??= fallbacks.find(candidate => candidate.breadth)?.breadth ?? null;
  report.derivatives = report.derivatives.map((metric, i) => {
    if (metric.value !== null) return metric;
    return fallbacks.map(candidate => candidate.derivatives[i]).find(item => item.value !== null) ?? metric;
  });
  report.funding = report.funding.map((metric, i) => freshestBriefingMetric(metric, fallbacks.map(candidate => candidate.funding[i])));
  return { ...report, closingInsights: summarizeClosingBriefing(report) };
}

export function fillMissingBriefingData(saved: Report, current: Report): Report | null {
  if (saved.type !== current.type || saved.period.end !== current.period.end ||
      saved.period.days.join(",") !== current.period.days.join(",")) return null;
  const flows = saved.flows.map(flow => flow.error
    ? current.flows.find(item => item.universe === flow.universe && !item.error) ?? flow
    : flow);
  const derivatives = saved.derivatives?.map(metric => {
    if (metric.value !== null) return metric;
    return current.derivatives.find(item => item.label === metric.label && item.basis === metric.basis &&
      item.value !== null && item.collectedAt) ?? metric;
  });
  if (!flows.some((flow, i) => flow !== saved.flows[i]) &&
      !derivatives?.some((metric, i) => metric !== saved.derivatives[i])) return null;
  const updated = { ...saved, flows, derivatives, createdAt: current.createdAt };
  return { ...updated, closingInsights: summarizeClosingBriefing(updated) };
}

async function briefingPython() {
  const configured = process.env.BRIEFING_PYTHON;
  if (configured && await fs.access(configured).then(() => true).catch(() => false)) return configured;
  const programFiles = process.env.ProgramFiles;
  if (process.platform === "win32" && programFiles) {
    const directory = path.join(programFiles, "WindowsApps");
    const runtimes = await fs.readdir(directory).catch(() => []);
    const ordered = runtimes.filter(name => name.startsWith("OpenAI.CodexPrimaryRuntime."))
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
    for (const runtime of ordered) {
      const executable = path.join(directory, runtime, "dependencies", "python", "python.exe");
      if (await fs.access(executable).then(() => true).catch(() => false)) return executable;
    }
  }
  throw new Error("브리핑 PDF를 만드는 Python 실행 파일을 찾을 수 없습니다.");
}

export async function writeBriefingFiles(root: string, report: Report, canWrite: () => Promise<boolean> = async () => true) {
  const missing = report.indices.find(index => index.error);
  if (missing) throw new Error("필수 KRX 지수 자료 대기 · " + missing.error);
  const python = await briefingPython();
  const { local } = briefingDirectories(root);
  await fs.mkdir(local, { recursive: true });
  const id = report.type + "-" + report.period.end;
  // Stage on the archive volume. The runtime-created directory keeps these
  // files out of Next.js deployment dependency tracing.
  const temporary = await fs.mkdtemp(path.join(local, ".briefing-"));
  const directory = pathToFileURL(temporary + path.sep);
  const input = new URL("report.json", directory);
  const output = new URL("report.pdf", directory);
  try {
    await fs.writeFile(input, JSON.stringify(report), { flag: "wx" });
    await run(python, [path.join(root, "scripts", "briefing-pdf.py"), fileURLToPath(input), fileURLToPath(output)], { timeout: 120_000, windowsHide: true })
      .catch(() => { throw new Error("브리핑 PDF를 생성하지 못했습니다."); });
    if ((await fs.stat(output)).size <= 1000) throw new Error("브리핑 PDF가 비어 있습니다.");
    if (!await canWrite()) return false;
    await fs.rename(output, path.join(local, id + ".pdf"));
    await fs.rename(input, path.join(local, id + ".json"));
    return true;
  } finally {
    await Promise.all([input, output].map(file => fs.rm(file, { force: true }).catch(() => {})));
    await fs.rmdir(temporary).catch(() => {});
  }
}
