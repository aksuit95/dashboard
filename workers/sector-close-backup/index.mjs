import { hasKrxCalendar, KR_HOLIDAYS, KR_UNCONFIRMED, krxCloseTime } from "../../config/market-calendar.ts";

const repository = "aksuit95/dashboard";
const branch = "cursor/personal-dashboard-readme";
const repoApi = `https://api.github.com/repos/${repository}`;
const branchApi = `${repoApi}/git/ref/heads/${branch}`;
const workflowApi = `${repoApi}/actions/workflows/sector-daily.yml`;
const activeStatuses = ["queued", "in_progress", "requested", "waiting", "pending"];
const crons = ["20 7 * * MON-FRI","0 8 * * MON-FRI","30 22 * * MON-FRI"];

function requestOptions() {
  return { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(12_000) };
}

async function github(fetcher, token, path, operation) {
  const response = await fetcher(path, {
    ...requestOptions(),
    ...operation,
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "dashboard-sector-close-backup",
      "x-github-api-version": "2022-11-28",
      authorization: `Bearer ${token}`,
      ...(operation?.body ? { "content-type": "application/json" } : {}),
    },
  });
  if (!response.ok) throw new Error(`GitHub ${operation?.method ?? "GET"} HTTP ${response.status}`);
  return response;
}

async function branchHead(fetcher, token) {
  const response = await github(fetcher, token, branchApi);
  const head = (await response.json()).object?.sha;
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error("Invalid production branch reference");
  return head;
}

async function sectorDate(fetcher, head) {
  const response = await fetcher(`https://raw.githubusercontent.com/${repository}/${head}/data/sectors/board.json`, requestOptions());
  if (!response.ok || !response.body) throw new Error(`Sector publication HTTP ${response.status}`);

  // The validated sector publisher writes schemaVersion and latestDate before the large snapshots object.
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let prefix = "";
  let size = 0;
  try {
    while (size < 4096) {
      const { done, value } = await reader.read();
      if (done) break;
      prefix += decoder.decode(value.subarray(0, 4096 - size), { stream: true });
      const match = /^\s*\{\s*"schemaVersion"\s*:\s*1\s*,\s*"latestDate"\s*:\s*"(\d{4}-\d{2}-\d{2})"\s*,/.exec(prefix);
      if (match && new Date(`${match[1]}T00:00:00Z`).toISOString().slice(0, 10) === match[1]) return match[1];
      size += value.byteLength;
    }
    throw new Error("Cannot verify sector publication date");
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function activeRun(fetcher, token) {
  const counts = await Promise.all(activeStatuses.map(async status => {
    const query = new URLSearchParams({ branch, status, per_page: "1" });
    const result = await github(fetcher, token, `${workflowApi}/runs?${query}`);
    const body = await result.json();
    if (!Number.isSafeInteger(body.total_count) || body.total_count < 0 || !Array.isArray(body.workflow_runs)
        || (body.total_count > 0) !== (body.workflow_runs.length > 0)) {
      throw new Error("Cannot verify active workflow runs");
    }
    return body.total_count ? status : null;
  }));
  return counts.find(Boolean);
}

export async function checkSectorClose(env, scheduledTime, fetcher = fetch, now = Date.now()) {
  const local = new Date(scheduledTime + 9 * 3_600_000);
  const morning = local.getUTCHours() === 7;
  const date = new Date(local.getTime() - (morning ? 86400000 : 0)).toISOString().slice(0,10);
  const currentDate = new Date(now + 9 * 3_600_000).toISOString().slice(0, 10);
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const close = Date.parse(`${date}T${krxCloseTime(date)}:00+09:00`);
  if (currentDate !== local.toISOString().slice(0,10) || weekday === 0 || weekday === 6 || KR_HOLIDAYS[date] || now < close) {
    return { result: "no_completed_session", date };
  }
  if (!hasKrxCalendar(date) || (KR_UNCONFIRMED[date] && krxCloseTime(date) === "15:30")) return { result: "calendar_unverified", date };

  const token = env.GITHUB_WORKFLOW_TOKEN;
  if (!token) throw new Error("Missing GITHUB_WORKFLOW_TOKEN");
  async function complete(head, published) {
    if (published !== date) return published > date;
    const response = await fetcher("https://raw.githubusercontent.com/"+repository+"/"+head+"/data/close-status.json", requestOptions());
    if (response.status === 404) return false;
    if (!response.ok) throw new Error("Close status HTTP "+response.status);
    const state = await response.json();
    if (state.version !== 1 || !Array.isArray(state.missing) || !/^\d{4}-\d{2}-\d{2}$/.test(state.date))
      throw new Error("Cannot verify close status");
    return state.date === date && !state.missing.length;
  }
  const head = await branchHead(fetcher, token);
  let publishedDate = await sectorDate(fetcher, head);
  if (await complete(head, publishedDate)) return { result: "already_published", date, publishedDate };

  const latestHead = await branchHead(fetcher, token);
  if (latestHead !== head) {
    publishedDate = await sectorDate(fetcher, latestHead);
    if (await complete(latestHead, publishedDate)) return { result: "already_published", date, publishedDate };
  }
  const status = await activeRun(fetcher, token);
  if (status) return { result: "workflow_active", date, status };

  await github(fetcher, token, `${workflowApi}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: branch, inputs: { recovery_only: morning || publishedDate === date } }),
  });
  return { result: "dispatch_accepted", date, publishedDate };
}

export default {
  async scheduled(event, env) {
    if (!crons.includes(event.cron.toUpperCase())) throw new Error("Unexpected backup schedule");
    console.log(JSON.stringify(await checkSectorClose(env, event.scheduledTime)));
  },
};
