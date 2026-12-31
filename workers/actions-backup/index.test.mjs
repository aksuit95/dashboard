import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { dueChecks } from "./schedules.mjs";
import { checkScheduledBackups } from "./index.mjs";
import { publicationCurrent } from "./publications.mjs";

const head = "a".repeat(40);
const date = "2026-12-02";
const time = (hour, day = date) => Date.parse(`${day}T${hour}:00+09:00`);
const env = { GITHUB_WORKFLOW_TOKEN: "fixture-token" };
const settings = new Set(["radar", "liquidity", "kofia", "short", "alerts", "etf", "pension", "events", "proxy", "usSector", "indicators"]);
const short = (asOf, universe = "kospi200") => ({
  schema_version: "short-selling.krx-close.v1", universe, is_sample: false, as_of: asOf,
});

function stub({ current = false, status, busy, previous, changeHead, badSnapshot, failGroups, liquidity } = {}) {
  const posts = [];
  const requests = [];
  let headReads = 0;
  async function fetcher(input, init) {
    const url = new URL(input);
    requests.push(url);
    if (url.hostname === "raw.githubusercontent.com") {
      expect(init.headers?.authorization).toBeUndefined();
      if (url.pathname.endsWith("/data/market-liquidity/board.json") && liquidity) return Response.json(liquidity);
      const universe = url.pathname.includes("short-selling-kosdaq150") ? "kosdaq150" : "kospi200";
      if (!url.pathname.endsWith("/summary.json")) return new Response(null, { status: 404 });
      return Response.json(badSnapshot ? { as_of: date } : short(current ? date : "2026-12-01", universe));
    }
    expect(init.headers?.authorization).toBe("Bearer fixture-token");
    if (url.pathname.includes("/git/ref/")) return Response.json({ object: { sha: changeHead && headReads++ % 2 === 1 ? "b".repeat(40) : head } });
    if (url.pathname.includes("/concurrency_groups/")) {
      if (failGroups) return new Response(null, { status: 403 });
      if (!busy) return new Response(null, { status: 404 });
      const group_name = url.pathname.split("/").at(-1);
      return Response.json({ group_name, total_count: 1, group_members: [{ status: "pending" }] });
    }
    if (url.pathname.endsWith("/runs")) {
      const found = (status && url.searchParams.get("status") === status) || (previous && url.searchParams.has("created"));
      return Response.json({ total_count: found ? 1 : 0, workflow_runs: found ? [{ id: 1 }] : [] });
    }
    if (url.pathname.endsWith("/dispatches")) {
      posts.push({ workflow: url.pathname.split("/").at(-2), body: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    }
    throw new Error("Unexpected fixture URL");
  }
  return { fetcher, posts, requests };
}

function run(stubbed, clock = "21:00", dryRun = false) {
  const timeOfCheck = time(clock);
  return checkScheduledBackups(env, timeOfCheck, { fetcher: stubbed.fetcher, now: timeOfCheck, dryRun });
}

describe("Cloudflare workflow calendars", () => {
  it("covers 12 backup workflows during a regular weekday", () => {
    const checks = Array.from({ length: 288 }, (_, index) => dueChecks(time("00:00") + index * 300_000)).flat();
    expect(new Set(checks.map(x => x.workflow)).size).toBe(12);
    expect(new Set(checks.map(x => x.check.kind))).toEqual(settings);
    expect(checks.some(x => x.workflow === "sector-daily.yml")).toBe(false);
  });

  it("selects only the intended calendar and retry scopes", () => {
    const calendar = Array.from({ length: 288 }, (_, index) => dueChecks(time("00:00") + index * 300_000))
      .flat().filter(round => round.check.kind === "events");
    expect(calendar).toHaveLength(10);
    expect(calendar[5].fallbackStart).toBe(time("03:30"));
    expect(new Set(calendar.map(round => round.original))).toEqual(new Set([time("02:30"),time("03:10")]));
    expect(calendar[0]).toMatchObject({ workflow: "events-daily.yml", fallbackStart: time("02:50") });
    expect(calendar[0].inputs).toBeUndefined();
    expect(dueChecks(time("02:50", "2026-12-06")).some(round => round.check.kind === "events")).toBe(true);
    expect(dueChecks(time("08:20")).find(x => x.check.kind === "indicators").inputs.scope).toBe("indexes-and-treasury");
    expect(dueChecks(time("18:20", "2026-12-25")).some(x => x.check.kind === "radar")).toBe(false);
    expect(dueChecks(time("20:20", "2027-01-01")).some(x => x.check.kind === "short")).toBe(false);
    expect(dueChecks(time("20:20", "2027-01-04")).find(x => x.check.kind === "short")?.check.date).toBe("2027-01-04");
    expect(dueChecks(time("20:20", "2027-01-05")).find(x => x.check.kind === "short")?.check.date).toBe("2027-01-05");
  });

  it("only backs up the morning ETF round for the preceding KRX session", () => {
    const etf = (clock, day) => dueChecks(time(clock, day)).find(round => round.check.kind === "etf");
    expect(etf("10:25", "2026-12-07")).toMatchObject({
      original: time("10:05", "2026-12-07"),
      check: { date: "2026-12-04" },
      inputs: { scheduled_backup: true },
    });
    expect(etf("10:25", "2026-11-20").check.date).toBe("2026-11-19");
    expect(etf("10:25", "2026-12-28").check.date).toBe("2026-12-24");
    expect(etf("10:25", "2026-12-25")).toBeUndefined();
    expect(etf("10:25", "2026-12-06")).toBeUndefined();
    for (const clock of ["10:20", "10:50", "20:20"]) expect(etf(clock)).toBeUndefined();
  });

  it("checks all US risk indicators at 08:20 KST in winter and summer", () => {
    const indicator = (clock, day) => dueChecks(time(clock, day)).find(round => round.check.kind === "indicators");
    expect(indicator("08:15")).toBeUndefined();
    expect(indicator("08:20")).toMatchObject({
      check: { cashDate: "2026-12-01", treasuryDate: "2026-12-01", proxy: false },
      inputs: { scope: "indexes-and-treasury" },
    });
    expect(indicator("08:20", "2026-07-11")).toMatchObject({
      check: { cashDate: "2026-07-10", treasuryDate: "2026-07-10" },
    });
    expect(indicator("08:20", "2026-11-12")).toMatchObject({
      check: { cashDate: "2026-11-11", treasuryDate: null }, inputs: { scope: "indexes" },
    });
    expect(indicator("08:20", "2026-11-27")).toBeUndefined();
    for (const clock of ["09:20", "10:20", "11:20", "12:20", "13:20"]) expect(indicator(clock)).toBeUndefined();
  });

  it("handles New York DST, Thanksgiving and the following early close", () => {
    expect(dueChecks(time("05:45", "2026-07-08")).find(x => x.check.kind === "proxy").check.date).toBe("2026-07-07");
    expect(dueChecks(time("06:45")).find(x => x.check.kind === "proxy").check.date).toBe("2026-12-01");
    expect(dueChecks(time("09:20", "2026-11-27")).some(x => x.check.kind === "indicators")).toBe(false);
    expect(dueChecks(time("03:45", "2026-11-28")).find(x => x.check.kind === "proxy").check.date).toBe("2026-11-27");
    expect(dueChecks(time("03:45")).some(x => x.check.kind === "proxy")).toBe(false);
  });
});

describe("backup dispatch safety", () => {
  it.each([
    ["KRX_REGULAR_CLOSE", "2026-12-01", undefined, "dispatch_accepted"],
    ["KRX_REGULAR_CLOSE_1530", "2026-12-01", undefined, "dispatch_accepted"],
    ["KRX_REGULAR_CLOSE", date, undefined, "already_published"],
    ["KRX_REGULAR_CLOSE", "2026-12-01", "queued", "workflow_active"],
    ["KRX_REGULAR_CLOSE", "2026-12-01", "in_progress", "workflow_active"],
    ["NXT_CLOSE", "2026-12-01", undefined, "verification_failed"],
  ])("checks derivatives backups with %s and latest date %s (%s)", async (priceBasis, latestOptionsDate, status, expected) => {
    const publishedSeries = { value: [{ date }] };
    const liquidity = {
      version: 1, priceBasis, derivativeSession: "KRX_DAY",
      KOSPI: publishedSeries, KOSDAQ: publishedSeries, totals: publishedSeries,
      foreign: publishedSeries, volatility: publishedSeries, putCall: { value: [{ date: latestOptionsDate }] },
    };
    const github = stub({ liquidity, status });
    const runs = await run(github, "18:50");
    expect(runs.find(round => round.workflow === "market-liquidity-daily.yml")?.result).toBe(expected);
    expect(github.posts.filter(post => post.workflow === "market-liquidity-daily.yml")).toEqual(expected === "dispatch_accepted"
      ? [{ workflow: "market-liquidity-daily.yml", body: { ref: "cursor/personal-dashboard-readme" } }] : []);
  });

  it("dispatches the same full calendar workflow only during its backup window", async () => {
    const github = stub();
    expect(await run(github, "02:45")).toEqual([]);
    expect((await run(github, "02:50")).map(round => round.result)).toEqual(["dispatch_accepted"]);
    expect(github.posts).toEqual([{ workflow: "events-daily.yml", body: { ref: "cursor/personal-dashboard-readme" } }]);
  });

  it("dispatches only one short-selling job in a shared group for each tick", async () => {
    const github = stub();
    const runs = await run(github);
    expect(runs.map(x => x.result)).toEqual(["dispatch_accepted", "group_busy"]);
    expect(github.posts).toEqual([{ workflow: "short-selling-daily.yml", body: { ref: "cursor/personal-dashboard-readme" } }]);
  });

  it("checks the second market independently when the first already has a backup", async () => {
    const github = stub();
    const fetcher = async (input, init) => {
      const url = new URL(input);
      if (url.pathname.includes("/short-selling-daily.yml/runs") && url.searchParams.has("created")) {
        return Response.json({ total_count: 1, workflow_runs: [{ id: 1 }] });
      }
      return github.fetcher(input, init);
    };
    const when = time("21:00");
    expect((await checkScheduledBackups(env, when, { now: when, fetcher })).map(x => x.result)).toEqual(["already_dispatched", "dispatch_accepted"]);
    expect(github.posts[0].workflow).toBe("short-selling-kosdaq150-daily.yml");
  });

  it.each(["queued", "in_progress", "requested", "waiting", "pending"])("skips a %s workflow", async status => {
    const github = stub({ status });
    expect((await run(github)).every(x => x.result === "workflow_active")).toBe(true);
    expect(github.posts).toHaveLength(0);
  });

  it.each([
    [{ current: true }, "already_published"], [{ previous: true }, "already_dispatched"],
    [{ busy: true }, "group_busy"], [{ badSnapshot: true }, "verification_failed"],
    [{ failGroups: true }, "verification_failed"],
  ])("does not dispatch with %j", async (options, expected) => {
    const github = stub(options);
    expect((await run(github)).every(x => x.result === expected)).toBe(true);
    expect(github.posts).toHaveLength(0);
  });

  it("defers on a concurrent push and does not POST in verification mode", async () => {
    const changed = stub({ changeHead: true });
    expect((await run(changed)).map(x => x.result)).toContain("publication_changed");
    const dry = stub();
    expect((await run(dry, "21:00", true)).every(x => x.result === "would_dispatch")).toBe(true);
    expect(changed.posts).toHaveLength(0);
    expect(dry.posts).toHaveLength(0);
  });

  it("fits the Workers Free subrequest budget in the busiest window", async () => {
    const github = stub();
    await run(github, "20:30", true);
    expect(github.requests.length).toBeLessThanOrEqual(50);
  });
});

describe("published snapshot checks", () => {
  it("streams the checked-in large JSON snapshots using the publishers' schemas", async () => {
    const file = async path => new Response(await readFile(path));
    const radar = JSON.parse(await readFile("data/index-technical/breadth.json", "utf8"));
    const proxy = JSON.parse(await readFile("data/proxy-close/board.json", "utf8"));
    const etf = JSON.parse(await readFile("data/etf/holdings.json", "utf8"));
    const usSector = JSON.parse(await readFile("data/us-sectors/board.json", "utf8"));
    for (const check of [
      { kind: "radar", date: radar.asOf },
      { kind: "proxy", date: proxy.usAsOf },
      { kind: "usSector", date: usSector.latestDate },
      { kind: "etf", date: etf.lastAttempt.expected },
    ]) {
      const expected = check.kind !== "etf" || etf.lastAttempt.error === null;
      expect(await publicationCurrent(check, {}, file, time("21:00"))).toBe(expected);
    }
  });

  it("detects an incomplete market-indicator refresh", async () => {
    const check = { kind: "indicators", cashDate: date, treasuryDate: date, proxy: false };
    const file = async path => Response.json({ asOf: path.includes("us2y") ? "2026-12-01" : date, status: "ok" });
    expect(await publicationCurrent(check, {}, file, time("21:00"))).toBe(false);
    const failed = async path => Response.json({ asOf: date, status: path.includes("us2y") ? "error" : "ok" });
    expect(await publicationCurrent(check, {}, failed, time("21:00"))).toBe(false);
    expect(await publicationCurrent(check, {}, async () => Response.json({ asOf: date, status: "ok" }), time("21:00"))).toBe(true);
  });

  it("keeps the radar backup eligible when closing prices are current but the listings are stale", async () => {
    const check = { kind: "radar", date };
    const file = (universeAsOf) => async (path) => Response.json(path.endsWith("/board.json") ? {
      version: 2, exchange: "KRX", priceBasis: "KRX_REGULAR_CLOSE_1530", priceTime: "15:30 KST",
      asOf: date, fetchedAt: new Date(time("18:00")).toISOString(), universeAsOf,
    } : { exchange: "KRX", priceBasis: "KRX_REGULAR_CLOSE_1530", asOf: date });
    expect(await publicationCurrent(check, {}, file("2026-12-01"), time("18:20"))).toBe(false);
    expect(await publicationCurrent(check, {}, file(date), time("18:20"))).toBe(true);
  });
});

it("keeps successful 02:30 feeds during the additional 03:30 check", async () => {
  const round = dueChecks(time("03:30")).find(x=>x.check.kind==="events");
  const feeds = Object.fromEntries(["show","ism","dart","krRate","krCpi","krJobs","krIndustry","krGdp","krExports","krConsensus","usEarnings"]
    .map(key=>[key,{updatedAt:new Date(time("02:54")).toISOString(),error:null}]));
  const current = () => publicationCurrent(round.check,round,async()=>Response.json({feeds}),time("03:30"));
  expect(await current()).toBe(true);
  feeds.dart.error="timeout";
  expect(await current()).toBe(false);
});
