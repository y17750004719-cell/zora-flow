import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ROOT } from "../config/data-root.js";
import { readEnvWithFallback } from "../config/env-fallback.js";

/** Share the existing daily pipeline log with server/worker diagnostics. */
export function writeLogFile(line: string) {
  const path = readEnvWithFallback(
    process.env,
    "ZORA_LOG_FILE",
    "LOOMIC_LOG_FILE",
  )?.trim();
  const target = path
    ? resolve(PROJECT_ROOT, path)
    : fileURLToPath(
        new URL(
          `../../logs/pipeline-${new Date().toISOString().slice(0, 10)}.log`,
          import.meta.url,
        ),
      );
  try {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    appendFileSync(target, line, { mode: 0o600 });
  } catch (error) {
    // Logging must not turn a filesystem error into a failed generation or server crash.
    process.stderr.write(
      `${JSON.stringify({ level: "warn", event: "log_file_write_failed", message: error instanceof Error ? error.message : String(error) })}\n`,
    );
  }
}
