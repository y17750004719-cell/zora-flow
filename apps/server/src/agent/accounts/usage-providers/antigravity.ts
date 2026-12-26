// Adapted from stablyai/orca (src/main/rate-limits/providers/antigravity/antigravity-usage-command.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/rate-limits/providers/antigravity/antigravity-usage-response.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
type Run = (args: string[]) => Promise<string>;
const defaultRun: Run = async (args) =>
  (
    await exec("agy", args, {
      env: (() => {
        const {
          CODEX_HOME: _codex,
          CLAUDE_CONFIG_DIR: _claude,
          ...env
        } = process.env;
        return { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
      })(),
      timeout: 30_000,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    })
  ).stdout;
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function versionAtLeast(version: number[], min: number[]) {
  for (let i = 0; i < 3; i++) {
    if ((version[i] ?? 0) !== (min[i] ?? 0))
      return (version[i] ?? 0) > (min[i] ?? 0);
  }
  return true;
}
export async function fetchAntigravityUsage(run: Run = defaultRun) {
  try {
    const match = (await run(["--version"])).match(/\b(\d+)\.(\d+)\.(\d+)\b/);
    if (!match) return { status: "unavailable" as const };
    const version = match.slice(1).map(Number);
    if (!versionAtLeast(version, [1, 5, 22]))
      return { status: "unavailable" as const };
    const output = await run(["usage", "--output-format", "json"]);
    for (const line of output.split("\n")) {
      if (!line.trim().startsWith("{")) continue;
      let payload: unknown;
      try {
        payload = JSON.parse(line);
      } catch {
        continue;
      }
      if (!record(payload)) continue;
      if (
        (typeof payload.num_turns === "number" && payload.num_turns > 0) ||
        (typeof payload.conversation_id === "string" &&
          payload.conversation_id) ||
        (Array.isArray(payload.denied_actions) && payload.denied_actions.length)
      ) {
        return { status: "unavailable" as const };
      }
      if (
        payload.status !== "SUCCESS" ||
        !record(payload.command) ||
        payload.command.name !== "usage" ||
        !record(payload.command.data) ||
        !Array.isArray(payload.command.data.groups)
      )
        continue;
      const buckets = payload.command.data.groups.flatMap((group: unknown) => {
        if (
          !record(group) ||
          typeof group.name !== "string" ||
          !Array.isArray(group.buckets)
        )
          return [];
        return group.buckets.flatMap((bucket: unknown) => {
          if (
            !record(bucket) ||
            typeof bucket.id !== "string" ||
            typeof bucket.remaining_fraction !== "number" ||
            !Number.isFinite(bucket.remaining_fraction) ||
            bucket.disabled === true
          )
            return [];
          const reset =
            typeof bucket.reset_time === "string"
              ? Date.parse(bucket.reset_time)
              : Number.NaN;
          return [
            {
              id: bucket.id,
              group: group.name,
              usedPercent: Math.max(
                0,
                Math.min(
                  100,
                  Math.round((1 - bucket.remaining_fraction) * 100),
                ),
              ),
              windowDurationMins:
                bucket.window === "5h"
                  ? 300
                  : bucket.window === "weekly"
                    ? 10080
                    : null,
              resetsAt: Number.isFinite(reset) && reset > 0 ? reset : null,
            },
          ];
        });
      });
      return { status: "available" as const, buckets };
    }
    return { status: "unavailable" as const };
  } catch {
    return { status: "unavailable" as const };
  }
}
