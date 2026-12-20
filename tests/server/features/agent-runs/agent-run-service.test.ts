import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  FileDatabase,
  tableRows,
} from "../../../../apps/server/src/database/file-store.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { createAgentRunMetadataService } from "../../../../apps/server/src/features/agent-runs/agent-run-service.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";

describe("agent run recovery", () => {
  let root: string | undefined;

  afterEach(async () => {
    if (root) {
      closeSqlite(root);
      await rm(root, { recursive: true, force: true });
    }
    root = undefined;
  });

  it("marks accepted and running records as interrupted, including hidden project runs", async () => {
    root = await mkdtemp(join(tmpdir(), "zora-agent-run-recovery-"));
    const database = new FileDatabase(root);
    const client = { database } as never;
    const service = createAgentRunMetadataService({
      getAdminClient: () => client,
    });

    await database.transaction((state) => {
      tableRows(state, "projects").push({
        id: "project-1",
        archived_at: new Date().toISOString(),
        deleted_at: new Date().toISOString(),
      });
      tableRows(state, "canvases").push({
        id: "canvas-1",
        project_id: "project-1",
      });
      tableRows(state, "chat_sessions").push({
        id: "session-1",
        canvas_id: "canvas-1",
      });
      tableRows(state, "agent_runs").push(
        { id: "accepted", session_id: "session-1", status: "accepted" },
        { id: "running", session_id: "session-1", status: "running" },
        { id: "completed", session_id: "session-1", status: "completed" },
      );
    });

    await expect(service.recoverInterruptedRuns()).resolves.toBe(2);
    const runs = await database.transaction((state) => state.agent_runs);
    expect(runs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "accepted",
          status: "failed",
          error_code: "server_restart",
          completed_at: expect.any(String),
        }),
        expect.objectContaining({
          id: "running",
          status: "failed",
          error_code: "server_restart",
        }),
        expect.objectContaining({ id: "completed", status: "completed" }),
      ]),
    );
  });

  it("persists concurrent runs idempotently and restores lifetime usage after reopening storage", async () => {
    root = await mkdtemp(join(tmpdir(), "zora-agent-stats-"));
    const settings = {
      dataRoot: root,
      localStorageRoot: join(root, "storage"),
      port: 3001,
    };
    const client = createLocalClient(settings);
    await client.database.transaction((state) => {
      tableRows(state, "chat_sessions").push({ id: "session" });
    });
    const service = createAgentRunMetadataService({
      getAdminClient: () => client,
    });
    const update = {
      completedAt: "2026-11-04T00:00:00Z",
      status: "completed" as const,
      usage: {
        inputTokens: 100,
        outputTokens: 10,
        totalTokens: 110,
        cachedInputTokens: 50,
      },
      performance: {
        requestCount: 1,
        usageSampleCount: 1,
        requests: [{ kind: "main" as const, latencyMs: 100 }],
        toolLatencies: {},
        toolTotalMs: 0,
        toolWallTimeMs: 0,
      },
    };
    await Promise.all(
      Array.from({ length: 12 }, async (_, index) => {
        const runId = `run-${index}`;
        await service.createAcceptedRun({
          runId,
          sessionId: "session",
          threadId: "thread",
        });
        await service.updateRun({ ...update, runId });
        await service.updateRun({ ...update, runId });
      }),
    );
    const reopened = createAgentRunMetadataService({
      getAdminClient: () => createLocalClient(settings),
    });
    expect(await reopened.getSessionStats("session")).toMatchObject({
      usage: {
        runCount: 12,
        reportedRunCount: 12,
        usageComplete: true,
        usage: { totalTokens: 1320 },
      },
      performance: { sampleCount: 12, cacheHitRate: 0.5 },
    });
  });
});
