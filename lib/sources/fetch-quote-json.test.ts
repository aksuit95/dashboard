import { expect, it, vi } from "vitest";
import { fetchQuoteJson } from "./fetch-quote-json";

it("preserves request options and adds quote response defaults", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ price: 100 }));
  const controller = new AbortController();
  await expect(fetchQuoteJson(fetcher, "https://example.test/quotes", {
    method: "POST", cache: "no-store", body: "{}", headers: new Headers({ "content-type": "application/json", Accept: "application/custom+json" }),
    signal: controller.signal,
  })).resolves.toEqual({ price: 100 });

  const init = fetcher.mock.calls[0][1];
  expect(init).toMatchObject({ method: "POST", cache: "no-store", body: "{}" });
  const headers = new Headers(init?.headers);
  expect(headers.get("accept")).toBe("application/custom+json");
  expect(headers.get("content-type")).toBe("application/json");
  expect(headers.get("user-agent")).toBe("Mozilla/5.0");
  controller.abort();
  expect(init?.signal?.aborted).toBe(true);
});

it("rejects a failed HTTP request before parsing its body", async () => {
  const response = new Response("offline", { status: 503 });
  const json = vi.spyOn(response, "json");
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
  await expect(fetchQuoteJson(fetcher, "https://example.test/quotes")).rejects.toThrow("503");
  expect(json).not.toHaveBeenCalled();
});
