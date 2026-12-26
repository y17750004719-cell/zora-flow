// Adapted from stablyai/orca (src/main/rate-limits/service/credential-change-fingerprint.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export function credentialWatchPaths(
  provider: "codex" | "claude",
  managedHome?: string,
  userHome = homedir(),
): string[] {
  if (provider === "codex") {
    const dir = managedHome ?? join(userHome, ".codex");
    return [join(dir, "auth.json"), join(dir, "config.toml")];
  }
  const dir = managedHome ?? join(userHome, ".claude");
  return [
    ...(managedHome ? [] : [join(userHome, ".claude.json")]),
    join(dir, ".credentials.json"),
    join(dir, "config.json"),
    join(dir, "settings.json"),
  ];
}

const CREDENTIAL_STAT_TIMEOUT_MS = 1_000;
type PendingStat = { waiters: Set<(value: string) => void> };
const pendingStatByPath = new Map<string, PendingStat>();

function subscribeStat(
  filePath: string,
  onSettled: (value: string) => void,
): () => void {
  let entry = pendingStatByPath.get(filePath);
  if (!entry) {
    entry = { waiters: new Set() };
    pendingStatByPath.set(filePath, entry);
    const current = entry;
    const deliver = (value: string): void => {
      if (pendingStatByPath.get(filePath) === current) {
        pendingStatByPath.delete(filePath);
      }
      const listeners = [...current.waiters];
      current.waiters.clear();
      for (const listener of listeners) {
        listener(value);
      }
    };
    stat(filePath).then(
      (info) =>
        deliver(`${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.ino}`),
      (error: unknown) => {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        deliver(
          code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unreadable",
        );
      },
    );
  }
  entry.waiters.add(onSettled);
  return () => {
    entry.waiters.delete(onSettled);
  };
}

export function readCredentialPathsFingerprint(
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<string> {
  if (paths.length === 0) {
    return Promise.resolve("missing");
  }
  if (signal?.aborted) {
    return Promise.resolve("unreadable");
  }
  return new Promise<string>((resolve) => {
    let settled = false;
    let remaining = paths.length;
    const parts = Array.from<string>({ length: paths.length });
    const unsubscribes: (() => void)[] = [];
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const finish = (value: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      signal?.removeEventListener("abort", onAbort);
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
      resolve(value);
    };
    const onAbort = (): void => finish("unreadable");
    timeoutId = setTimeout(
      () => finish("unreadable"),
      CREDENTIAL_STAT_TIMEOUT_MS,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    paths.forEach((filePath, index) => {
      unsubscribes.push(
        subscribeStat(filePath, (value) => {
          if (settled) {
            return;
          }
          parts[index] = value;
          remaining -= 1;
          if (remaining > 0) {
            return;
          }
          if (parts.every((part) => part === "missing")) {
            finish("missing");
          } else if (parts.some((part) => part === "unreadable")) {
            finish("unreadable");
          } else {
            finish(parts.join("|"));
          }
        }),
      );
    });
  });
}
