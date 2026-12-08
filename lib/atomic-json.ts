import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export async function atomicJson(file: string, value: unknown, { indent = 0, trailingNewline = true } = {}) {
  const contents = JSON.stringify(value, null, indent) + (trailingNewline ? "\n" : "");
  await atomicWriteText(file, contents);
}

export async function atomicWriteText(file: string, contents: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = file + "." + randomUUID() + ".tmp";
  const handle = await fs.open(temporary, "wx");
  try {
    try {
      await handle.writeFile(contents, "utf8");
    } finally {
      await handle.close();
    }
    // Windows scanners and readers can briefly hold the destination open.
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(temporary, file);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (attempt >= 6 || !["EPERM", "EBUSY", "EACCES"].includes(code ?? "")) throw error;
        await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
      }
    }
  } finally {
    await fs.unlink(temporary).catch(() => undefined);
  }
}
