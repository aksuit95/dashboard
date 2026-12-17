import { afterEach, expect, it, vi } from "vitest";
import { deploymentRead } from "./deployment-read";
import { marketLiveRefreshDelay } from "./market/market-live-refresh";
import { publicDataHeaders } from "./public-data-headers";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const at = (time: string) => Date.parse(time + "+09:00");

it("limits CDN freshness to KRX session and publication boundaries, including late close", () => {
  vi.stubEnv("VERCEL", "1");
  const clock = vi.spyOn(Date, "now");
  for (const time of ["2026-11-20T15:29:54", "2026-11-20T15:59:54", "2026-11-19T16:29:54"]) {
    const started = at(time);
    clock.mockReturnValue(started + 1000);
    expect(publicDataHeaders(300, started)["Vercel-CDN-Cache-Control"]).toBe("public, s-maxage=5");
    clock.mockReturnValue(started + 6000);
    expect(publicDataHeaders(300, started)).toEqual({ "Cache-Control": "no-store" });
  }
  expect(publicDataHeaders(0)).toEqual({ "Cache-Control": "no-store" });
  vi.stubEnv("VERCEL", "");
  expect(publicDataHeaders(300)).toEqual({ "Cache-Control": "no-store" });
});

it("keeps live sampling, slows settled closes and wakes for the next open", () => {
  const date = "2026-11-20";
  const closed = { date, state: "closed" } as const;
  expect(marketLiveRefreshDelay({ date, state: "open" }, at(date + "T10:00:00"))).toBe(15_000);
  expect(marketLiveRefreshDelay(closed, at(date + "T15:31:00"))).toBe(60_000);
  expect(marketLiveRefreshDelay(closed, at("2026-11-22T12:00:00"))).toBe(900_000);
  expect(marketLiveRefreshDelay(closed, at("2026-11-23T08:59:57"))).toBe(3000);
  expect(marketLiveRefreshDelay(closed, at("2026-11-23T09:00:00"))).toBe(0);
});

it("shares in-flight deployment reads by key and retries failures, missing files and local reads", async () => {
  vi.stubEnv("VERCEL", "1");
  const source = vi.fn(async (key: string): Promise<string | null> => key)
    .mockRejectedValueOnce(new Error("read failed")).mockResolvedValueOnce(null);
  const load = deploymentRead(source);
  await expect(load("a")).rejects.toThrow("read failed");
  expect(await load("a")).toBeNull();
  expect(await Promise.all([load("a"), load("a"), load("b")])).toEqual(["a", "a", "b"]);
  expect(await load("a")).toBe("a");
  expect(source).toHaveBeenCalledTimes(4);
  vi.stubEnv("VERCEL", "");
  await load("a");
  expect(source).toHaveBeenCalledTimes(5);
});
