import { describe, expect, it, vi } from "vitest";

import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import type { AuthenticatedUser } from "../../../../apps/server/src/database/user.js";
import * as executors from "../../../../apps/server/src/features/jobs/job-executor.js";
import { createJobService } from "../../../../apps/server/src/features/jobs/job-service.js";
import { structuredLogger } from "../../../../apps/server/src/utils/structured-logger.js";

const user: AuthenticatedUser = {
  id: "user-1",
  email: "user@example.test",
  accessToken: "token",
  userMetadata: {},
};

const job = {
  id: "job-1",
  workspace_id: "workspace-1",
  project_id: null,
  canvas_id: null,
  session_id: null,
  thread_id: null,
  queue_name: "image_generation_jobs",
  job_type: "image_generation",
  status: "queued",
  payload: { prompt: "test" },
  result: null,
  error_code: null,
  error_message: null,
  attempt_count: 0,
  max_attempts: 3,
  created_by: user.id,
  created_at: "2026-10-18T00:00:00.000Z",
  updated_at: "2026-10-18T00:00:00.000Z",
  started_at: null,
  completed_at: null,
  failed_at: null,
  canceled_at: null,
};

function setup(rpcResult: { data: unknown; error: unknown }) {
  const operation = vi.fn().mockResolvedValue(rpcResult);
  const client = { operation };
  const queueClient = { send: vi.fn() };
  const service = createJobService({
    createUserClient: () => client as never,
    getAdminClient: () => ({}) as never,
  });
  return { service, operation, queueClient };
}

describe("job service atomic creation", () => {
  it("surfaces failed durable attempt updates instead of returning fabricated counts", async () => {
    const service = createJobService({
      createUserClient: () => ({}) as never,
      getAdminClient: () =>
        ({
          operation: vi.fn(async () => ({
            data: null,
            error: { message: "disk unavailable" },
          })),
        }) as never,
    });
    await expect(service.incrementAttempt("job-1")).rejects.toMatchObject({
      code: "job_query_failed",
    });
  });

  it("starts retries and preserves cancellation when a late result arrives", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } = await import("@zora/shared");
    const { loadServerEnv } = await import(
      "../../../../apps/server/src/config/env.js"
    );
    const { createLocalClient } = await import(
      "../../../../apps/server/src/local-client.js"
    );
    const root = await mkdtemp(join(tmpdir(), "zora-job-state-"));
    try {
      const client = createLocalClient(loadServerEnv({ dataRoot: root }, {}));
      await client.operation("bootstrap_local_viewer");
      const service = createJobService({
        createUserClient: () => client,
        getAdminClient: () => client,
      });
      const localUser = { ...user, id: LOCAL_USER_ID };
      const created = await service.createJob(localUser, {
        workspaceId: LOCAL_WORKSPACE_ID,
        jobType: "image_generation",
        payload: {},
      });
      await service.markFailed(created.id, "retry", "temporary failure");
      await service.markRunning(created.id);
      expect((await service.getJobAdmin(created.id)).status).toBe("running");
      await service.markSucceeded(created.id, { image: true });
      expect(await service.getJobAdmin(created.id)).toMatchObject({
        status: "succeeded",
        error_code: null,
        error_message: null,
      });

      const canceled = await service.createJob(localUser, {
        workspaceId: LOCAL_WORKSPACE_ID,
        jobType: "video_generation",
        payload: {},
      });
      await service.markRunning(canceled.id);
      await service.markFailed(canceled.id, "retry", "temporary failure");
      await expect(
        service.cancelJob(localUser, canceled.id),
      ).resolves.toMatchObject({
        status: "canceled",
      });
      await service.markRunning(canceled.id);
      await service.markSucceeded(canceled.id, { ignored: true });
      expect((await service.getJobAdmin(canceled.id)).status).toBe("canceled");
    } finally {
      closeSqlite(root);
      await rm(root, { recursive: true, force: true });
    }
  });

  it("delegates record creation and queueing to one RPC", async () => {
    const { service, operation, queueClient } = setup({
      data: [job],
      error: null,
    });

    await expect(
      service.createJob(user, {
        workspaceId: "workspace-1",
        jobType: "image_generation",
        payload: { prompt: "test" },
      }),
    ).resolves.toMatchObject({ id: "job-1", status: "queued" });

    expect(operation).toHaveBeenCalledWith("create_job_and_enqueue", {
      p_workspace_id: "workspace-1",
      p_project_id: null,
      p_canvas_id: null,
      p_session_id: null,
      p_thread_id: null,
      p_queue_name: "image_generation_jobs",
      p_job_type: "image_generation",
      p_payload: { prompt: "test" },
      p_created_by: "user-1",
    });
    expect(queueClient.send).not.toHaveBeenCalled();
  });

  it("maps an RPC failure without attempting a compensating delete", async () => {
    const { service, operation, queueClient } = setup({
      data: null,
      error: { message: "queue unavailable" },
    });

    await expect(
      service.createJob(user, {
        workspaceId: "workspace-1",
        jobType: "image_generation",
        payload: {},
      }),
    ).rejects.toMatchObject({ code: "job_create_failed", statusCode: 500 });
    expect(operation).toHaveBeenCalledTimes(1);
    expect(queueClient.send).not.toHaveBeenCalled();
  });

  it.each(["Could not detect file type", "Invalid inline image encoding"])(
    "treats %s as a malformed upload",
    async (message) => {
      const { service } = setup({ data: null, error: { message } });
      await expect(
        service.createJob(user, {
          workspaceId: "workspace-1",
          jobType: "image_generation",
          payload: {},
        }),
      ).rejects.toMatchObject({ statusCode: 400, code: "job_create_failed" });
    },
  );

  it("logs create failures, exposes file validation errors, and hides unknown details", async () => {
    const log = vi
      .spyOn(structuredLogger, "error")
      .mockImplementation(() => {});
    try {
      const invalidFile = setup({
        data: null,
        error: {
          code: "P0001",
          message:
            "File type mismatch: declared image/png, detected image/jpeg",
        },
      });
      await expect(
        invalidFile.service.createJob(user, {
          workspaceId: "workspace-1",
          canvasId: "canvas-1",
          jobType: "image_generation",
          payload: {},
        }),
      ).rejects.toMatchObject({
        statusCode: 400,
        message: "上传文件类型校验失败，请重新上传正确格式的文件。",
      });
      expect(log).toHaveBeenCalledWith(
        "job_create_failed",
        expect.objectContaining({
          jobType: "image_generation",
          canvasId: "canvas-1",
          code: "P0001",
          message: expect.stringContaining("File type mismatch"),
        }),
      );

      const unknown = setup({
        data: null,
        error: { message: "private database detail" },
      });
      await expect(
        unknown.service.createJob(user, {
          workspaceId: "workspace-1",
          jobType: "image_generation",
          payload: {},
        }),
      ).rejects.toMatchObject({
        statusCode: 500,
        message: "Failed to create job record.",
      });
    } finally {
      log.mockRestore();
    }
  });
});

it("fences a stale worker from publishing files, canvas results and queue acknowledgements", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } = await import("@zora/shared");
  const { loadServerEnv } = await import(
    "../../../../apps/server/src/config/env.js"
  );
  const { createLocalClient } = await import(
    "../../../../apps/server/src/local-client.js"
  );
  const { createFileQueue, withQueueClaim } = await import(
    "../../../../apps/server/src/queue/file-queue.js"
  );
  const { readLocalAsset, writeClaimedAsset } = await import(
    "../../../../apps/server/src/storage/local-assets.js"
  );
  const { insertGeneratedMedia } = await import(
    "../../../../apps/server/src/features/canvas/generated-media-writer.js"
  );
  const root = await mkdtemp(join(tmpdir(), "zora-fenced-job-"));
  try {
    const client = createLocalClient(loadServerEnv({ dataRoot: root }, {}));
    await client.operation("bootstrap_local_viewer");
    const { data } = await client.operation(
      "create_project_with_canvas_local",
      {
        p_user_id: LOCAL_USER_ID,
        p_workspace_id: LOCAL_WORKSPACE_ID,
        p_name: "Audit",
        p_slug: "audit",
      },
    );
    const canvasId = (data as unknown as { canvas: { id: string } }).canvas.id;
    const service = createJobService({
      createUserClient: () => client,
      getAdminClient: () => client,
    });
    const created = await service.createJob(
      { ...user, id: LOCAL_USER_ID },
      {
        workspaceId: LOCAL_WORKSPACE_ID,
        canvasId,
        jobType: "image_generation",
        payload: {},
      },
    );
    const one = createFileQueue(root);
    const two = createFileQueue(root);
    const queue = created.queue_name;
    const [first] = await one.read(queue, 120, 1);
    if (!first) throw new Error("Expected a claim");
    const claim = { queue, messageId: first.msg_id, version: first.read_ct };
    const path = `${LOCAL_WORKSPACE_ID}/generated/${created.id}.png`;
    const result = {
      asset_id: "asset",
      signed_url: "http://fixture.invalid/file",
      object_path: path,
      mime_type: "image/png",
      width: 20,
      height: 20,
    };
    const write = (bytes: string) =>
      writeClaimedAsset(
        client.database,
        "project-assets",
        path,
        Buffer.from(bytes),
      );
    await withQueueClaim(root, claim, () => write("abandoned staged result"));
    await one.setVt(claim, -1);
    await expect(
      service.settleClaimedJob(
        claim,
        created.id,
        { status: "failed", errorCode: "old", errorMessage: "old" },
        false,
      ),
    ).rejects.toMatchObject({ code: "queue_lease_lost" });
    const [replacement] = await two.read(queue, 120, 1);
    if (!replacement) throw new Error("Expected reassignment");
    const current = { ...claim, version: replacement.read_ct };
    await withQueueClaim(root, current, () => write("current result"));
    await expect(
      withQueueClaim(root, claim, () => write("late stale result")),
    ).rejects.toMatchObject({ code: "queue_lease_lost" });
    expect(
      await readLocalAsset(client.database.storageRoot, "project-assets", path),
    ).toEqual(Buffer.from("current result"));
    await expect(
      withQueueClaim(root, claim, () =>
        insertGeneratedMedia(client, canvasId, created.id, result, {}),
      ),
    ).rejects.toMatchObject({ code: "queue_lease_lost" });
    await withQueueClaim(root, current, () =>
      insertGeneratedMedia(client, canvasId, created.id, result, {}),
    );
    await expect(
      service.settleClaimedJob(
        claim,
        created.id,
        { status: "succeeded", result: { stale: true } },
        true,
      ),
    ).rejects.toMatchObject({ code: "queue_lease_lost" });
    expect(
      await service.settleClaimedJob(
        current,
        created.id,
        { status: "succeeded", result },
        true,
      ),
    ).toBe(true);
    expect(await service.getJobAdmin(created.id)).toMatchObject({
      status: "succeeded",
      result,
    });
    expect(client.database.rows("queue_messages")).toEqual([]);

    const localUser = { ...user, id: LOCAL_USER_ID };
    for (const submitFirst of [false, true]) {
      const job = await service.createJob(localUser, {
        workspaceId: LOCAL_WORKSPACE_ID,
        jobType: "image_generation",
        payload: {},
      });
      const [entry] = await one.read(queue, 120, 1);
      if (!entry) throw new Error("Expected cancel fixture claim");
      const cancelClaim = {
        queue,
        messageId: entry.msg_id,
        version: entry.read_ct,
      };
      expect(
        await service.claimJobForExecution(cancelClaim, job.id, true),
      ).toMatchObject({ attempt_count: 1 });
      const submit = () =>
        withQueueClaim(root, cancelClaim, () =>
          service.beginProviderSubmission(job.id, "mock"),
        );
      if (submitFirst) await submit();
      const canceled = await service.cancelJob(localUser, job.id);
      expect(await service.cancelJob(localUser, job.id)).toEqual(canceled);
      if (submitFirst) expect(canceled.remote_cancel_status).toBe("local_stop");
      else {
        expect(canceled.remote_cancel_status).toBeUndefined();
        await expect(submit()).rejects.toMatchObject({ code: "job_canceled" });
      }
      expect(
        await service.claimJobForExecution(cancelClaim, job.id, true),
      ).toBeNull();
      await one.archive(cancelClaim);
    }

    const { remoteCancellation } = await import(
      "../../../../apps/server/src/features/jobs/executors/remote-cancellation.js"
    );
    for (const accepts of [true, false]) {
      const job = await service.createJob(localUser, {
        workspaceId: LOCAL_WORKSPACE_ID,
        jobType: "image_generation",
        payload: {},
      });
      const [entry] = await one.read(queue, 120, 1);
      if (!entry) throw new Error("Expected remote cancel fixture claim");
      const remoteClaim = {
        queue,
        messageId: entry.msg_id,
        version: entry.read_ct,
      };
      await service.claimJobForExecution(remoteClaim, job.id, true);
      await withQueueClaim(root, remoteClaim, () =>
        service.beginProviderSubmission(job.id, "mock", undefined, true),
      );
      const requested = await service.cancelJob(localUser, job.id);
      expect(requested).toMatchObject({
        status: "running",
        remote_cancel_status: "pending",
      });
      expect(await service.cancelJob(localUser, job.id)).toEqual(requested);
      const cancel = vi
        .fn<() => Promise<boolean>>()
        .mockRejectedValueOnce(new Error("temporary connection failure"))
        .mockResolvedValue(accepts);
      const control = remoteCancellation(client, job.id);
      await withQueueClaim(root, remoteClaim, () => control.request(cancel));
      expect(await service.cancelJob(localUser, job.id)).toEqual(requested);
      if (accepts) {
        await withQueueClaim(root, remoteClaim, () => control.request(cancel));
        await withQueueClaim(root, remoteClaim, () => control.request(cancel));
        await expect(
          withQueueClaim(root, remoteClaim, () => control.observe("canceled")),
        ).rejects.toMatchObject({ code: "job_canceled" });
      } else {
        await expect(
          withQueueClaim(root, remoteClaim, () => control.request(cancel)),
        ).rejects.toMatchObject({ code: "job_canceled" });
      }
      expect(cancel).toHaveBeenCalledTimes(2);
      expect(await service.getJobAdmin(job.id)).toMatchObject({
        status: "canceled",
        remote_cancel_status: accepts ? "confirmed" : "rejected",
      });
      await one.archive(remoteClaim);
    }
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  { case: "provider can cancel", canCancel: true, remote: true },
  { case: "provider cannot cancel", canCancel: false, remote: false },
  {
    case: "immediate policy ignores the capability",
    canCancel: true,
    immediate: true,
    remote: false,
  },
  {
    case: "historical marker enables cancellation under immediate policy",
    canCancel: false,
    immediate: true,
    historical: true,
    remote: true,
  },
])(
  "handles submission and cancellation when $case",
  async ({ canCancel, immediate, historical, remote }) => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } = await import("@zora/shared");
    const { loadServerEnv } = await import(
      "../../../../apps/server/src/config/env.js"
    );
    const { createLocalClient } = await import(
      "../../../../apps/server/src/local-client.js"
    );
    const root = await mkdtemp(join(tmpdir(), "zora-cancel-policy-"));
    const registration = executors.getExecutorRegistration("video_generation");
    const policy = vi.spyOn(executors, "getExecutorRegistration");
    if (immediate && registration)
      policy.mockReturnValue({
        ...registration,
        policy: { ...registration.policy, cancel: "immediate" },
      });
    try {
      const client = createLocalClient(loadServerEnv({ dataRoot: root }, {}));
      await client.operation("bootstrap_local_viewer");
      const service = createJobService({
        createUserClient: () => client,
        getAdminClient: () => client,
      });
      const localUser = { ...user, id: LOCAL_USER_ID };
      const job = await service.createJob(localUser, {
        workspaceId: LOCAL_WORKSPACE_ID,
        jobType: "video_generation",
        payload: {},
      });
      await service.markRunning(job.id);
      await service.beginProviderSubmission(
        job.id,
        "mock",
        "connection",
        canCancel,
      );
      const persisted = () =>
        client.database.rows("background_jobs", [job.id])[0];
      expect(persisted()).toMatchObject({
        generation_started_at: expect.any(String),
        vendor_name: "mock",
        vendor_recovery_key: "connection",
      });
      expect(persisted()?.remote_cancel_capable).toBe(
        canCancel && !immediate ? true : undefined,
      );
      if (historical) {
        await client.database.withWriteLock(() =>
          client.database.sqlite
            .prepare(
              "UPDATE background_jobs SET data=json_patch(data,?) WHERE id=?",
            )
            .run(
              JSON.stringify({
                generation_started_at: null,
                remote_cancel_capable: true,
                vendor_prediction_id: "old-task",
              }),
              job.id,
            ),
        );
      }
      const canceled = await service.cancelJob(localUser, job.id);
      expect(canceled).toMatchObject({
        status: remote ? "running" : "canceled",
        remote_cancel_status: remote ? "pending" : "local_stop",
      });
      expect(await service.cancelJob(localUser, job.id)).toEqual(canceled);
      await expect(
        service.beginProviderSubmission(job.id, "wrong", "replacement", true),
      ).rejects.toMatchObject({
        code: remote ? "provider_recovery_unavailable" : "job_canceled",
      });
      expect(persisted()).toMatchObject({
        vendor_name: "mock",
        vendor_recovery_key: "connection",
        ...(historical ? { vendor_prediction_id: "old-task" } : {}),
      });
    } finally {
      policy.mockRestore();
      closeSqlite(root);
      await rm(root, { recursive: true, force: true });
    }
  },
);
