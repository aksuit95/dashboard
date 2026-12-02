import { dueChecks, cron } from "./schedules.mjs";
import { publicationCurrent } from "./publications.mjs";

const repository = "aksuit95/dashboard";
const branch = "cursor/personal-dashboard-readme";
const repoApi = `https://api.github.com/repos/${repository}`;
const branchApi = `${repoApi}/git/ref/heads/${branch}`;
const activeStatuses = ["queued", "in_progress", "requested", "waiting", "pending"];

const requestOptions = () => ({ redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(12_000) });

function gitHubClient(fetcher, token) {
  return async (url, { missing = false, ...operation } = {}) => {
    const response = await fetcher(url, {
      ...requestOptions(),
      ...operation,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "dashboard-actions-backup",
        "x-github-api-version": "2026-03-10",
        ...(operation.body ? { "content-type": "application/json" } : {}),
      },
    });
    if (missing && response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub ${operation.method ?? "GET"} HTTP ${response.status}`);
    return response;
  };
}

async function branchHead(github) {
  const response = await github(branchApi);
  const head = (await response.json()).object?.sha;
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error("Invalid production branch reference");
  return head;
}

function runList(github, workflowApi, search) {
  const query = new URLSearchParams({ branch, per_page: "1", ...search });
  return github(`${workflowApi}/runs?${query}`).then(async response => {
    const body = await response.json();
    if (!Number.isSafeInteger(body.total_count) || body.total_count < 0 || !Array.isArray(body.workflow_runs)
        || (body.total_count > 0) !== (body.workflow_runs.length > 0)) {
      throw new Error(`Cannot verify workflow runs (${search.status ?? search.event})`);
    }
    return body.total_count > 0;
  });
}

async function groupBusy(github, group) {
  const response = await github(`${repoApi}/actions/concurrency_groups/${encodeURIComponent(group)}`, { missing: true });
  if (!response) return false;
  const body = await response.json();
  if (body.group_name !== group || !Number.isSafeInteger(body.total_count) || body.total_count < 0 || !Array.isArray(body.group_members)) {
    throw new Error("Cannot verify concurrency group");
  }
  return body.total_count > 0 || body.group_members.length > 0;
}

async function checkRound(context, round, claimed) {
  const { github, fetcher, now, dryRun } = context;
  const { workflow, group, fallbackStart, check, inputs } = round;
  const workflowApi = `${repoApi}/actions/workflows/${workflow}`;
  if (claimed.has(group) || await groupBusy(github, group)) return "group_busy";

  // Keep a failed dispatch from starting again every five minutes during the same window.
  if (await runList(github, workflowApi, { event: "workflow_dispatch", created: `>=${new Date(fallbackStart).toISOString()}` })) {
    return "already_dispatched";
  }
  const head = await branchHead(github);
  async function file(path) {
    const response = await fetcher(`https://raw.githubusercontent.com/${repository}/${head}/${path}`, requestOptions());
    if (response.status === 404) return null;
    if (!response.ok || !response.body) throw new Error(`Publication HTTP ${response.status}: ${path}`);
    return response;
  }
  if (await publicationCurrent(check, round, file, now)) return "already_published";
  if ((await Promise.all(activeStatuses.map(status => runList(github, workflowApi, { status })))).some(Boolean)) {
    return "workflow_active";
  }
  if (await branchHead(github) !== head) return "publication_changed";
  if (await groupBusy(github, group)) return "group_busy";
  if (dryRun) return "would_dispatch";

  await github(`${workflowApi}/dispatches`, {
    method: "POST", body: JSON.stringify({ ref: branch, ...(inputs ? { inputs } : {}) }),
  });
  claimed.add(group);
  return "dispatch_accepted";
}

export async function checkScheduledBackups(env, scheduledTime, { fetcher = fetch, now = Date.now(), dryRun = false } = {}) {
  // Discard stale Cloudflare events instead of starting a batch for an old slot.
  if (scheduledTime > now || now - scheduledTime >= 5 * 60_000) return [];
  const due = dueChecks(scheduledTime);
  if (!due.length) return [];
  const token = env.GITHUB_WORKFLOW_TOKEN;
  if (!token) throw new Error("Missing GITHUB_WORKFLOW_TOKEN");
  const context = { github: gitHubClient(fetcher, token), fetcher, now, dryRun };
  const claimed = new Set();
  const results = [];
  for (const round of due) {
    const details = { workflow: round.workflow, original: new Date(round.original).toISOString() };
    try {
      results.push({ ...details, result: await checkRound(context, round, claimed) });
    } catch (error) {
      results.push({ ...details, result: "verification_failed", error: error instanceof Error ? error.message : "Unknown error" });
    }
  }
  return results;
}

export default {
  async scheduled(event, env) {
    if (event.cron !== cron) throw new Error("Unexpected backup schedule");
    const results = await checkScheduledBackups(env, event.scheduledTime);
    for (const outcome of results) console.log(JSON.stringify(outcome));
    if (results.some(outcome => outcome.result === "verification_failed")) throw new Error("Could not verify one or more workflow backups");
  },
};
