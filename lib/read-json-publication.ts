import { readFile } from "node:fs/promises";

export async function readJsonPublication<T>(file: string, validate: (value: unknown) => T): Promise<T | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return validate(JSON.parse(text));
}
