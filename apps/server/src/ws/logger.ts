import { writeLogFile } from "../utils/log-file.js";

/**
 * Structured logger for WebSocket + Agent pipeline.
 *
 * - stdout: human-readable one-liner with color-coded level
 * - file: JSON lines, one file per day (pipeline-YYYY-MM-DD.log)
 *
 * Default directory: apps/server/logs/; ZORA_LOG_FILE overrides the file.
 *
 * Usage:
 *   const log = createPipelineLogger("ws");
 *   log.info("connected", { userId });
 *   log.warn("auth_failed", { reason: "token expired" });
 *   log.lap("thread_resolved");  // auto-tracks elapsed ms
 */

type LogLevel = "info" | "warn" | "error";

const LEVEL_NUM: Record<LogLevel, number> = { info: 30, warn: 40, error: 50 };
const LEVEL_LABEL: Record<LogLevel, string> = {
  info: "INFO",
  warn: "WARN",
  error: "ERROR",
};

export type PipelineLogger = {
  info: (event: string, ctx?: Record<string, unknown>) => void;
  warn: (event: string, ctx?: Record<string, unknown>) => void;
  error: (event: string, ctx?: Record<string, unknown>) => void;
  /** Log with auto-calculated elapsed time since logger creation */
  lap: (event: string, ctx?: Record<string, unknown>) => void;
  /** Get elapsed ms since logger creation */
  elapsed: () => number;
};

export function createPipelineLogger(
  scope: string,
  baseCtx?: Record<string, unknown>,
): PipelineLogger {
  const t0 = Date.now();

  function emit(level: LogLevel, event: string, ctx?: Record<string, unknown>) {
    const now = Date.now();
    const entry = {
      level: LEVEL_NUM[level],
      time: now,
      scope,
      event,
      ...baseCtx,
      ...ctx,
    };
    const line = `${JSON.stringify(entry)}\n`;

    // stdout: human-friendly one-liner
    const ts = new Date(now).toISOString().slice(11, 23);
    const ctxStr = ctx
      ? ` ${Object.entries(ctx)
          .map(([k, v]) => `${k}=${v}`)
          .join(" ")}`
      : "";
    process.stdout.write(
      `${ts} [${LEVEL_LABEL[level]}] ${scope}.${event}${ctxStr}\n`,
    );

    // file: structured JSON lines (daily rotation)
    writeLogFile(line);
  }

  return {
    info: (event, ctx) => emit("info", event, ctx),
    warn: (event, ctx) => emit("warn", event, ctx),
    error: (event, ctx) => emit("error", event, ctx),
    lap: (event, ctx) =>
      emit("info", event, { ...ctx, elapsed_ms: Date.now() - t0 }),
    elapsed: () => Date.now() - t0,
  };
}
