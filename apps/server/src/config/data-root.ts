import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readEnvWithFallback } from "./env-fallback.js";

export const PROJECT_ROOT = fileURLToPath(
  new URL("../../../../", import.meta.url),
);
export const DEFAULT_DATA_ROOT = resolve(PROJECT_ROOT, "data");

/** Relative paths always resolve from the project, including pnpm package scripts. */
export function resolveDataRoot(
  value = readEnvWithFallback(
    process.env,
    "ZORA_DATA_ROOT",
    "LOOMIC_DATA_ROOT",
  ),
): string {
  const path = value?.trim();
  return path?.startsWith("~/")
    ? resolve(homedir(), path.slice(2))
    : resolve(PROJECT_ROOT, path || "data");
}
