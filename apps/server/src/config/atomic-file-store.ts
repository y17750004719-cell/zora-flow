import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";

export function createSerialQueue() {
  let tail = Promise.resolve();
  return function enqueue<T>(task: () => Promise<T>) {
    const current = tail.then(task);
    tail = current.then(
      () => {},
      () => {},
    );
    return current;
  };
}

export async function atomicWrite(
  filePath: string,
  contents: string,
  mode?: number,
) {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(tempPath, contents, {
      encoding: "utf8",
      mode,
      flag: "wx",
    });
    if (mode !== undefined) await fs.chmod(tempPath, mode);
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true });
    throw error;
  }
}

export async function readEnvFile(envFile: string): Promise<string> {
  try {
    return await fs.readFile(envFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export async function writeEnvFile(
  envFile: string,
  updates: Record<string, string | undefined>,
  previous: string,
) {
  const lines = previous.split(/\r?\n/);
  const seen = new Set<string>();
  const nextLines = lines.flatMap((line) => {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    const key = match?.[1];
    if (!key || !(key in updates)) return [line];
    if (seen.has(key) || updates[key] === undefined) return [];
    seen.add(key);
    return [`${key}=${JSON.stringify(updates[key])}`];
  });

  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key) && value !== undefined) {
      nextLines.push(`${key}=${JSON.stringify(value)}`);
    }
  }
  await atomicWrite(envFile, nextLines.join("\n"), 0o600);
}
