import { afterEach, expect, it, vi } from "vitest";
import { deploymentReader } from "./deployment-reader";

afterEach(() => { vi.unstubAllEnvs(); });

it("공유 읽기는 성공한 배포 파일만 재사용하고 로컬은 매번 읽는다", async () => {
  vi.stubEnv("VERCEL", "1");
  const read = vi.fn(async () => "valid" as string | null)
    .mockRejectedValueOnce(new Error("invalid")).mockResolvedValueOnce(null);
  const load = deploymentReader(read);
  await expect(load()).rejects.toThrow("invalid");
  expect(await load()).toBeNull();
  expect(await Promise.all([load(), load()])).toEqual(["valid", "valid"]);
  expect(await load()).toBe("valid");
  expect(read).toHaveBeenCalledTimes(3);
  vi.stubEnv("VERCEL", "");
  await Promise.all([load(), load()]);
  expect(read).toHaveBeenCalledTimes(5);
});
