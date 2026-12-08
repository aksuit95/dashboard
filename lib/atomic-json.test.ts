import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { atomicJson } from "./atomic-json";

it("publishes complete, independent JSON writes to the same destination", async () => {
  const root = path.resolve("tmp");
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, "atomic-json-test-"));
  try {
    const file = path.join(directory, "board.json");
    const snapshots = [{ close: 100, name: "코스피" }, { close: 110, name: "코스닥" }];
    await Promise.all(snapshots.map(snapshot => atomicJson(file, snapshot)));
    const published = await fs.readFile(file, "utf8");
    expect(snapshots.map(snapshot => JSON.stringify(snapshot) + "\n")).toContain(published);

    const invalid = { cyclic: {} };
    invalid.cyclic = invalid;
    await expect(atomicJson(file, invalid)).rejects.toThrow();
    expect(await fs.readFile(file, "utf8")).toBe(published);
    expect(await fs.readdir(directory)).toEqual(["board.json"]);
  } finally {
    await fs.unlink(path.join(directory, "board.json")).catch(() => undefined);
    await fs.rmdir(directory);
  }
});
