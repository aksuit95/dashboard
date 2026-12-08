import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sources/proxy-publication", () => ({ publishedProxyClose: vi.fn() }));
import { publishedProxyClose } from "@/lib/sources/proxy-publication";
import { GET } from "@/app/api/cron/proxy-close/[market]/route";
import vercel from "../../vercel.json";

const authorization = "Bearer test-cron-secret";
const fetchedAt = "2026-11-03T00:00:00Z";
const snapshot = {
  closeDate: "2026-11-02", usAsOf: "2026-11-02", fetchedAt, krFetchedAt: fetchedAt, usFetchedAt: fetchedAt,
  fxCloseAt: undefined, usdkrw: 1400, adrUsd: 8, priceBasis: "KRX_REGULAR_CLOSE", krSource: "KRX_OPEN_API",
  samsung: [],
  adr: [{ date: "2026-11-02", value: 12, premium: 12, commonKrw: 100000,
    adrPerShareKrw: 112000, adrDate: "2026-11-02", fxDate: "2026-11-02" }],
} satisfies Awaited<ReturnType<typeof publishedProxyClose>>;

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "test-cron-secret");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T09:00:00+09:00"));
  vi.mocked(publishedProxyClose).mockResolvedValue(snapshot);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

const invoke = (market: string, auth?: string) => GET(
  new Request(`https://example.com/api/cron/proxy-close/${market}`, {
    headers: auth ? { authorization: auth } : {},
  }), { params: Promise.resolve({ market }) },
);

describe("Vercel daily close cron", () => {
  it("keeps the CNN cron registered after proxy close jobs move to GitHub Actions", () => {
    const paths = vercel.crons.map(cron => cron.path);
    expect(paths).toContain("/api/cron/fear-greed");
    expect(paths.some(path => path.startsWith("/api/cron/proxy-close/"))).toBe(false);
  });
  it("rejects missing secrets and invalid credentials before reading the publication", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await invoke("us")).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
    expect((await invoke("kr", "Bearer incorrect")).status).toBe(401);
    expect(publishedProxyClose).not.toHaveBeenCalled();
  });
  it.each(["kr", "us"])("validates the publication for the %s job", async market => {
    const response = await invoke(market, authorization);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true, market, koreanCloseDate: "2026-11-02", adrCloseDate: "2026-11-02", fxDate: "2026-11-02",
      expectedCloseDate: "2026-11-02", publicationStatus: "current",
    });
    expect(publishedProxyClose).toHaveBeenCalledOnce();
  });
  it("reports the actual Korean close when a newer publication is pending", async () => {
    vi.setSystemTime(new Date("2026-11-03T16:00:00+09:00"));
    const response = await invoke("kr", authorization);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      koreanCloseDate: "2026-11-02", expectedCloseDate: "2026-11-03", publicationStatus: "stale",
    });
  });
  it("marks a special Korean session without a 15:30 close as missing", async () => {
    vi.setSystemTime(new Date("2026-11-19T16:30:00+09:00"));
    vi.mocked(publishedProxyClose).mockResolvedValue({ ...snapshot, closeDate: "2026-11-18" });
    expect(await (await invoke("kr", authorization)).json()).toMatchObject({
      koreanCloseDate: "2026-11-18", expectedCloseDate: "2026-11-19", publicationStatus: "missing",
    });
  });
  it("uses the 09:00 KST US refresh and checks both ADR and FX dates", async () => {
    vi.setSystemTime(new Date("2026-11-03T08:59:59+09:00"));
    vi.mocked(publishedProxyClose).mockResolvedValue({
      ...snapshot,
      adr: [{ ...snapshot.adr[0], adrDate: "2026-10-30", fxDate: "2026-10-30" }],
    });
    expect(await (await invoke("us", authorization)).json()).toMatchObject({
      expectedCloseDate: "2026-10-30", publicationStatus: "current",
    });
    vi.setSystemTime(new Date("2026-11-03T09:00:00+09:00"));
    vi.mocked(publishedProxyClose).mockResolvedValue({
      ...snapshot,
      adr: [{ ...snapshot.adr[0], fxDate: "2026-10-30" }],
    });
    expect(await (await invoke("us", authorization)).json()).toMatchObject({
      expectedCloseDate: "2026-11-02", publicationStatus: "stale",
    });
  });
  it("reports unavailable publications and rejects unknown markets", async () => {
    expect((await invoke("other", authorization)).status).toBe(400);
    expect(publishedProxyClose).not.toHaveBeenCalled();
    vi.mocked(publishedProxyClose).mockRejectedValue(new Error("unavailable"));
    expect((await invoke("us", authorization)).status).toBe(503);
  });
});
