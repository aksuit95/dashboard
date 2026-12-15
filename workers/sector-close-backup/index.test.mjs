import { describe, expect, it, vi } from "vitest";
import { checkSectorClose } from "./index.mjs";

const token = "test-token";
const env = { GITHUB_WORKFLOW_TOKEN: token };
const scheduled = Date.parse("2026-12-02T16:20:00+09:00");
const branch = "cursor/personal-dashboard-readme";
const head = "a".repeat(40);
const newerHead = "b".repeat(40);

function githubFixture({ dates = ["2026-11-30"], statuses = [], missing = [], moved = false, badRuns = false } = {}) {
  let heads = 0;
  return vi.fn(async (url, options) => {
    const target = new URL(url);
    if (target.pathname.includes("/git/ref/")) {
      expect(options.headers.authorization).toBe(`Bearer ${token}`);
      const sha = moved && heads > 0 ? newerHead : head;
      heads++;
      return Response.json({ object: { sha } });
    }
    if (target.hostname === "raw.githubusercontent.com") {
      expect(options.headers?.authorization).toBeUndefined();
      const day = url.includes(newerHead) ? dates[1] : dates[0];
      if (url.endsWith("close-status.json")) return Response.json({version:1,date:day,missing});
      return new Response(day ? JSON.stringify({ schemaVersion: 1, latestDate: day, snapshots: {} }) : "{}");
    }
    expect(options.headers.authorization).toBe(`Bearer ${token}`);
    if (target.pathname.endsWith("/runs")) {
      expect(target.searchParams.get("branch")).toBe(branch);
      if (badRuns) return Response.json({});
      const active = statuses.includes(target.searchParams.get("status"));
      return Response.json({ total_count: active ? 1 : 0, workflow_runs: active ? [{ id: 1 }] : [] });
    }
    expect(target.pathname.endsWith("/sector-daily.yml/dispatches")).toBe(true);
    expect(JSON.parse(options.body)).toEqual({ ref: branch, inputs: { recovery_only: dates[0]==="2026-12-02" } });
    return new Response(null, { status: 204 });
  });
}

const run = fetcher => checkSectorClose(env, scheduled, fetcher, scheduled);
const didDispatch = fetcher => fetcher.mock.calls.some(([, options]) => options.method === "POST");

describe("regular-close backup dispatch", () => {
  it("skips when the production branch already contains the session", async () => {
    const fetcher = githubFixture({ dates: ["2026-12-02"] });
    await expect(run(fetcher)).resolves.toMatchObject({ result: "already_published" });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("checks a reviewed 2027 session and defers the unconfirmed opening day", async () => {
    const jan4 = Date.parse("2027-01-04T16:20:00+09:00");
    const jan5 = Date.parse("2027-01-05T16:20:00+09:00");
    const fetcher = githubFixture({ dates: ["2027-01-05"] });
    await expect(checkSectorClose(env, jan4, fetcher, jan4)).resolves.toEqual({
      result: "calendar_unverified", date: "2027-01-04",
    });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(checkSectorClose(env, jan5, fetcher, jan5)).resolves.toMatchObject({
      result: "already_published", date: "2027-01-05",
    });
    expect(didDispatch(fetcher)).toBe(false);
  });

  it("rechecks publication if the branch advances", async () => {
    const fetcher = githubFixture({ moved: true, dates: ["2026-11-30", "2026-12-02"] });
    await expect(run(fetcher)).resolves.toMatchObject({ result: "already_published" });
    expect(didDispatch(fetcher)).toBe(false);
  });

  it.each(["queued", "in_progress", "requested", "waiting", "pending"])("skips on a %s workflow run", async status => {
    const fetcher = githubFixture({ statuses: [status] });
    await expect(run(fetcher)).resolves.toMatchObject({ result: "workflow_active", status });
    expect(didDispatch(fetcher)).toBe(false);
  });

  it("requests the existing workflow once when the snapshot is old and no run is active", async () => {
    const fetcher = githubFixture();
    await expect(run(fetcher)).resolves.toEqual({ result: "dispatch_accepted", date: "2026-12-02", publishedDate: "2026-11-30" });
    expect(fetcher.mock.calls.filter(([, options]) => options.method === "POST")).toHaveLength(1);
  });

  it("does not request a run if data or workflow state cannot be verified", async () => {
    for (const fetcher of [githubFixture({ dates: [null] }), githubFixture({ badRuns: true })]) {
      await expect(run(fetcher)).rejects.toThrow("Cannot verify");
      expect(didDispatch(fetcher)).toBe(false);
    }
  });

  it.each(["2026-11-19", "2026-12-25", "2026-12-05"])("skips an open session or a non-trading day %s", async date => {
    const at = Date.parse(`${date}T16:20:00+09:00`);
    const fetcher = githubFixture();
    await expect(checkSectorClose(env, at, fetcher, at)).resolves.toMatchObject({ result: "no_completed_session" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

it.each(["2026-12-02T17:00:00+09:00","2026-12-03T07:30:00+09:00"])("recovers partial close at %s",async time=>{
  const fetcher=githubFixture({dates:["2026-12-02"],missing:["value_investing"]});
  const at=Date.parse(time);
  await expect(checkSectorClose(env,at,fetcher,at)).resolves.toMatchObject({result:"dispatch_accepted",date:"2026-12-02"});
});
