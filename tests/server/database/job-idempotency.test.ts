import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "@zora/shared";
import { expect, it } from "vitest";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { tableRows } from "../../../apps/server/src/database/file-store.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { createJobService } from "../../../apps/server/src/features/jobs/job-service.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";

it("atomically reuses replayed and pending agent image jobs across service restarts", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-dedup-"));
  try {
    const env = loadServerEnv({ dataRoot: root }, {});
    const client = createLocalClient(env);
    await client.operation("bootstrap_local_viewer");
    const service = () =>
      createJobService({
        createUserClient: () => createLocalClient(env),
        getAdminClient: () => createLocalClient(env),
      });
    const user = {
      id: LOCAL_USER_ID,
      accessToken: "local",
      email: "",
      userMetadata: {},
    };
    const input = {
      workspaceId: LOCAL_WORKSPACE_ID,
      jobType: "image_generation" as const,
      idempotencyKey: "run-1:request",
      payload: {
        prompt: "red poster",
        model: "test",
        title: "Poster",
        placement: { run_id: "run-1" },
      },
    };
    const [first, concurrent] = await Promise.all([
      service().createJob(user, input),
      service().createJob(user, input),
    ]);
    expect(concurrent.id).toBe(first.id);
    const pending = await service().createJob(user, {
      ...input,
      idempotencyKey: "run-2:request",
      payload: {
        ...input.payload,
        title: "New title",
        placement: { run_id: "run-2" },
      },
    });
    expect(pending.id).toBe(first.id);
    const strict = await service().createJob(user, {
      ...input,
      strictIdempotency: true,
      payload: {
        ...input.payload,
        placement: {
          run_id: "run-1",
          visible_bounds: { x: 100, y: 100, width: 800, height: 600 },
        },
      },
    });
    expect(strict.id).toBe(first.id);
    await service().markSucceeded(first.id, { asset_id: "asset-1" });
    expect((await service().createJob(user, input)).id).toBe(first.id);
    expect(
      (
        await service().createJob(user, {
          ...input,
          idempotencyKey: "run-2:request",
        })
      ).id,
    ).toBe(first.id);
    const intentionalRepeat = await service().createJob(user, {
      ...input,
      idempotencyKey: "run-3:request",
    });
    expect(intentionalRepeat.id).not.toBe(first.id);
    const { idempotencyKey: _key, ...manualInput } = input;
    const manual = await service().createJob(user, manualInput);
    expect(manual.id).not.toBe(intentionalRepeat.id);
    await client.database.transaction((state) => {
      expect(tableRows(state, "queue_messages")).toHaveLength(3);
      expect(tableRows(state, "background_jobs")).toHaveLength(3);
    });
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});
