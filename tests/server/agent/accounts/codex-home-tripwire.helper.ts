// Adapted from stablyai/orca (config/scripts/runtime-verification/codex-account/codex-primary-home-tripwire.mjs @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
type Entry = {
  path: string;
  type: string;
  size?: number;
  mtimeMs?: number;
  ctimeMs?: number;
  ino?: number;
  contentDigest?: string;
};
export async function snapshotCodexHome(codexHome: string) {
  const entries: Entry[] = [];
  const scan = async (absolute: string, relative: string): Promise<void> => {
    const stat = await lstat(absolute);
    const type = stat.isDirectory()
      ? "directory"
      : stat.isFile()
        ? "file"
        : stat.isSymbolicLink()
          ? "symlink"
          : "other";
    entries.push({
      path: relative || ".",
      type,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      ino: stat.ino,
      ...(type === "file"
        ? {
            contentDigest: createHash("sha256")
              .update(await readFile(absolute))
              .digest("hex"),
          }
        : {}),
    });
    if (type === "directory")
      for (const child of (await readdir(absolute)).sort())
        await scan(
          join(absolute, child),
          relative ? join(relative, child) : child,
        );
  };
  try {
    await scan(resolve(codexHome), "");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    entries.push({ path: ".", type: "missing" });
  }
  return {
    digest: createHash("sha256").update(JSON.stringify(entries)).digest("hex"),
    entries,
  };
}
export function describeCodexHomeChange(
  before: Awaited<ReturnType<typeof snapshotCodexHome>>,
  after: Awaited<ReturnType<typeof snapshotCodexHome>>,
) {
  if (before.digest === after.digest) return null;
  const oldEntries = new Map(
    before.entries.map((entry) => [entry.path, entry]),
  );
  const newEntries = new Map(after.entries.map((entry) => [entry.path, entry]));
  return [...new Set([...oldEntries.keys(), ...newEntries.keys()])]
    .filter(
      (path) =>
        JSON.stringify(oldEntries.get(path)) !==
        JSON.stringify(newEntries.get(path)),
    )
    .sort();
}
