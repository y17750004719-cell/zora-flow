import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { structuredLogger } from "../../../apps/server/src/utils/structured-logger.js";
import { createPipelineLogger } from "../../../apps/server/src/ws/logger.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("appends server and pipeline diagnostics to the same configured file", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-logs-"));
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    const target = join(root, "nested", "events.log");
    vi.stubEnv("LOOMIC_LOG_FILE", target);
    structuredLogger.error("server_failure", {
      error: new Error("diagnostic"),
    });
    createPipelineLogger("ws").info("connected", { runId: "run-1" });
    const entries = (await readFile(target, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(entries).toMatchObject([
      {
        event: "server_failure",
        context: { error: { message: "diagnostic" } },
      },
      { event: "connected", scope: "ws", runId: "run-1" },
    ]);
    await writeFile(join(root, "file"), "cannot be a directory");
    vi.stubEnv("LOOMIC_LOG_FILE", join(root, "file", "events.log"));
    expect(() => structuredLogger.warn("survives_disk_error")).not.toThrow();
    expect(process.stderr.write).toHaveBeenCalledWith(
      expect.stringContaining("log_file_write_failed"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
