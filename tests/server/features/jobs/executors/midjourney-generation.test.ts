import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  mjParamsSchema,
} from "@zora/shared";
import sharp from "sharp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadServerEnv } from "../../../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../../../apps/server/src/database/sqlite-connection.js";
import {
  executeMidjourney,
  midjourneyConnectionIdentity,
  midjourneyEndpointIdentity,
  midjourneyRecoveryKey,
} from "../../../../../apps/server/src/features/jobs/executors/midjourney-generation.js";
import type { ExecutorContext } from "../../../../../apps/server/src/features/jobs/job-executor.js";
import { createJobService } from "../../../../../apps/server/src/features/jobs/job-service.js";
import {
  RemoteDownloadError,
  downloadRemoteImageSafely,
} from "../../../../../apps/server/src/features/jobs/safe-image-download.js";
import { MidjourneyClient } from "../../../../../apps/server/src/features/midjourney/client.js";
import { createLocalClient } from "../../../../../apps/server/src/local-client.js";
import { structuredLogger } from "../../../../../apps/server/src/utils/structured-logger.js";
let root = "";
let server: ReturnType<typeof createServer>;
let client: ReturnType<typeof createLocalClient>;
let ctx: ExecutorContext;
let url = "";
const id = "00000000-0000-4000-8000-000000000099";
const payload = {
  operation: "imagine",
  connection_id: "mj",
  prompt: "landscape",
  params: mjParamsSchema.parse({}),
};
const read = () =>
  JSON.parse(
    (
      client.database.sqlite
        .prepare("SELECT data FROM background_jobs WHERE id=?")
        .get(id) as { data: string }
    ).data,
  ) as Record<string, unknown>;
function patch(fields: Record<string, unknown>) {
  client.database.sqlite
    .prepare("UPDATE background_jobs SET data=json_patch(data,?) WHERE id=?")
    .run(JSON.stringify(fields), id);
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mj-executor-"));
  const png = await sharp({
    create: { width: 8, height: 8, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  server = createServer((_, res) => {
    res.writeHead(200, { "Content-Type": "image/png" });
    res.end(png);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const env = loadServerEnv(
    {
      dataRoot: root,
      localStorageRoot: join(root, "storage"),
      providerConnections: [
        {
          connectionId: "mj",
          providerId: "mj",
          protocol: "midjourney-proxy",
          baseUrl: url,
          apiKey: "secret",
          enabled: true,
          models: [],
          capabilities: [],
        },
      ],
    },
    {},
  );
  const connection = env.providerConnections[0];
  if (!connection) throw new Error("Missing connection fixture");
  client = createLocalClient(env);
  await client.operation("bootstrap_local_viewer");
  client.database.sqlite
    .prepare("INSERT INTO background_jobs(_key,data) VALUES(?,?)")
    .run(
      id,
      JSON.stringify({
        id,
        workspace_id: LOCAL_WORKSPACE_ID,
        created_by: LOCAL_USER_ID,
        job_type: "midjourney_generation",
        queue_name: "midjourney_generation_jobs",
        attempt_count: 1,
        max_attempts: 1,
        status: "running",
        payload: {
          ...payload,
          connection_identity: midjourneyConnectionIdentity(connection),
        },
        created_at: new Date().toISOString(),
      }),
    );
  ctx = {
    env,
    getAdminClient: () => client,
    jobService: createJobService({
      createUserClient: () => client,
      getAdminClient: () => client,
    }),
    queueClient: {} as ExecutorContext["queueClient"],
    queue: "midjourney_generation_jobs",
    msgId: 1,
    renewVt: vi.fn(async () => {}),
    downloadRemoteAsset: vi.fn(async () => png),
  };
});
afterEach(async () => {
  vi.restoreAllMocks();
  server?.close();
  closeSqlite(root);
  await rm(root, { recursive: true, force: true });
});
function success() {
  return {
    status: "SUCCESS",
    imageUrl: `${url}/image.png`,
    action: "IMAGINE",
    buttons: [{ label: "U1", customId: "U1", emoji: "" }],
    properties: { finalPrompt: "landscape --v 7.0" },
  };
}
it("persists a code 22 receipt with null metadata and recovers without resubmitting", async () => {
  const request = vi.spyOn(MidjourneyClient.prototype, "request");
  request.mockImplementation(async (path) => {
    if (path === "submit/imagine")
      return { code: 22, result: "task-22", properties: null };
    expect(path).toBe("task/task-22/fetch");
    expect(read().vendor_prediction_id).toBe("task-22");
    return { ...success(), properties: null };
  });
  const result = await executeMidjourney(id, { job_id: id }, ctx);
  patch({ vendor_output: null, download_completed_at: null, result: null });
  const recovered = await executeMidjourney(id, { job_id: id }, ctx);
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    "submit/imagine",
    "task/task-22/fetch",
    "task/task-22/fetch",
  ]);
  expect(recovered).toEqual(result);
  expect(result).toMatchObject({
    width: 8,
    height: 8,
    mime_type: "image/png",
    mj_result: { taskId: "task-22" },
  });
  expect(
    client.database.sqlite
      .prepare("SELECT count(*) AS n FROM asset_objects")
      .get(),
  ).toMatchObject({ n: 1 });
  expect(read().download_completed_at).toBeTypeOf("string");
});
it("persists code21 modal intent once and never resubmits after task recovery", async () => {
  vi.spyOn(MidjourneyClient.prototype, "submitImagine").mockResolvedValue({
    code: 21,
    result: "task-21",
  });
  const modal = vi
    .spyOn(MidjourneyClient.prototype, "submitModal")
    .mockImplementation(async () => {
      expect(read().modal_submitted_at).toBeTypeOf("string");
      return { code: 1, result: "task-21" };
    });
  const fetch = vi
    .spyOn(MidjourneyClient.prototype, "fetchTask")
    .mockResolvedValue(success());
  await executeMidjourney(id, { job_id: id }, ctx);
  patch({ vendor_output: null, download_completed_at: null, result: null });
  const submit = vi.spyOn(MidjourneyClient.prototype, "submitImagine");
  submit.mockClear();
  await executeMidjourney(id, { job_id: id }, ctx);
  expect(modal).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("refuses uncertain receipts and changed connections without submitting", async () => {
  patch({ generation_started_at: new Date().toISOString() });
  const submit = vi.spyOn(MidjourneyClient.prototype, "submitImagine");
  await expect(executeMidjourney(id, payload, ctx)).rejects.toThrow("回执缺失");
  expect(submit).not.toHaveBeenCalled();
  patch({
    payload: { ...payload, connection_identity: "changed" },
    vendor_prediction_id: "saved",
  });
  await expect(executeMidjourney(id, payload, ctx)).rejects.toThrow(
    "连接已变更",
  );
});
it("resumes saved output after a download interruption without a vendor request", async () => {
  patch({
    vendor_prediction_id: "saved",
    payload: { ...payload, connection_identity: null },
    vendor_recovery_key: midjourneyRecoveryKey(
      ctx.env.providerConnections[0] ?? {
        connectionId: "missing",
        baseUrl: "missing",
      },
    ),
    vendor_output: {
      url: `${url}/image.png`,
      result: {
        taskId: "saved",
        connectionId: "mj",
        speedMode: "default",
        action: "IMAGINE",
        resultKind: "grid",
        buttons: [],
        finalPrompt: "x",
      },
    },
  });
  const fetch = vi.spyOn(MidjourneyClient.prototype, "fetchTask");
  await executeMidjourney(id, { job_id: id }, ctx);
  expect(fetch).not.toHaveBeenCalled();
});
it("claims a pending MODAL once across concurrent executor recovery", async () => {
  patch({
    vendor_prediction_id: "modal-race",
    vendor_prediction_created_at: new Date().toISOString(),
  });
  const submit = vi.spyOn(MidjourneyClient.prototype, "submitImagine");
  const modal = vi
    .spyOn(MidjourneyClient.prototype, "submitModal")
    .mockResolvedValue({ code: 1, result: "modal-race" });
  let calls = 0;
  vi.spyOn(MidjourneyClient.prototype, "fetchTask").mockImplementation(
    async () => (++calls <= 2 ? { status: "MODAL" } : success()),
  );
  const results = await Promise.allSettled([
    executeMidjourney(id, {}, ctx),
    executeMidjourney(id, {}, ctx),
  ]);
  expect(modal).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
  expect(results.some((result) => result.status === "fulfilled")).toBe(true);
  expect(read().modal_submitted_at).toBeTypeOf("string");
});

it.each(["key", "proxy"] as const)(
  "rejects a queued task after changing %s before submitting",
  async (change) => {
    const submit = vi.spyOn(MidjourneyClient.prototype, "submitImagine");
    const connection = ctx.env.providerConnections[0];
    if (!connection) throw new Error("Missing connection fixture");
    if (change === "key") connection.apiKey = "new-test-key";
    else connection.proxy = { mode: "direct" };
    await expect(executeMidjourney(id, {}, ctx)).rejects.toThrow("连接已变更");
    expect(submit).not.toHaveBeenCalled();
  },
);

it.each(["proxy", "endpoint", "key", "total", "expired"] as const)(
  "uses only the saved image on recovery and handles %s",
  async (scenario) => {
    const connection = ctx.env.providerConnections[0];
    if (!connection) throw new Error("Missing connection fixture");
    const output = {
      url: `${url}/image.png`,
      result: {
        taskId: "saved",
        connectionId: "mj",
        speedMode: "default",
        action: "IMAGINE",
        resultKind: "grid",
        buttons: [],
        finalPrompt: "x",
      },
    };
    patch({
      payload: {
        ...(read().payload as object),
        connection_endpoint_identity: midjourneyEndpointIdentity(connection),
      },
      vendor_prediction_id: "saved",
      vendor_output: output,
      generation_completed_at: new Date().toISOString(),
    });
    const vendor = vi
      .spyOn(MidjourneyClient.prototype, "request")
      .mockRejectedValue(new Error("unexpected provider request"));
    if (scenario === "proxy") connection.proxy = { mode: "direct" };
    if (scenario === "endpoint") connection.baseUrl = "https://changed.example";
    if (scenario === "key") connection.apiKey = "changed";
    if (scenario === "total" || scenario === "expired") {
      ctx.downloadRemoteAsset = vi.fn(async () => {
        throw scenario === "total"
          ? new RemoteDownloadError("download_total_timeout", "total")
          : new RemoteDownloadError("download_http_error", "expired", {
              statusCode: 410,
            });
      });
    }
    const run = executeMidjourney(id, {}, ctx);
    if (scenario === "proxy") {
      await expect(run).resolves.toMatchObject({
        asset_id: expect.any(String),
      });
      expect(ctx.downloadRemoteAsset).toHaveBeenCalledWith(
        output.url,
        expect.objectContaining({ proxy: { mode: "direct" } }),
      );
      expect(read().download_completed_at).toBeTypeOf("string");
    } else if (scenario === "endpoint" || scenario === "key") {
      await expect(run).rejects.toThrow("连接已变更");
      expect(ctx.downloadRemoteAsset).not.toHaveBeenCalled();
    } else {
      await expect(run).rejects.toMatchObject({
        code:
          scenario === "total"
            ? "asset_download_failed"
            : "asset_download_expired",
      });
      expect(ctx.downloadRemoteAsset).toHaveBeenCalledOnce();
      if (scenario === "total") expect(read().vendor_output).toEqual(output);
      else expect(read().vendor_output).toBeNull();
    }
    expect(vendor).not.toHaveBeenCalled();
  },
);

it("logs blocked image downloads and preserves the receipt for a free retry", async () => {
  const projectId = "00000000-0000-4000-8000-000000000097";
  const canvasId = "00000000-0000-4000-8000-000000000098";
  const project = await client.from("projects").insert({
    id: projectId,
    workspace_id: LOCAL_WORKSPACE_ID,
    name: "Retry fixture",
    slug: "retry-fixture",
  });
  expect(project.error).toBeNull();
  const canvas = await client.from("canvases").insert({
    id: canvasId,
    project_id: projectId,
    name: "Retry fixture",
  });
  expect(canvas.error).toBeNull();
  patch({
    canvas_id: canvasId,
    payload: { ...(read().payload as object), node_id: "image" },
    vendor_prediction_id: "accepted",
  });
  const imageUrl = `${url}/private.png?token=signed-secret`;
  const vendor = vi
    .spyOn(MidjourneyClient.prototype, "request")
    .mockResolvedValue({ ...success(), imageUrl });
  const log = vi.spyOn(structuredLogger, "warn");
  const retryDownload = ctx.downloadRemoteAsset;
  const blockedDownload = vi.fn(downloadRemoteImageSafely);
  ctx.downloadRemoteAsset = blockedDownload;
  await expect(executeMidjourney(id, {}, ctx)).rejects.toMatchObject({
    code: "asset_download_failed",
    message: expect.stringContaining("远端地址被安全策略拦截"),
    cause: expect.objectContaining({ code: "download_blocked_address" }),
  });
  expect(log).toHaveBeenCalledWith(
    "remote_asset_download_failed",
    expect.objectContaining({
      jobId: id,
      jobType: "midjourney_generation",
      attempt: 1,
      errorCode: "download_blocked_address",
    }),
  );
  expect(JSON.stringify(log.mock.calls)).not.toMatch(
    /private.png|signed-secret/,
  );
  expect(blockedDownload).toHaveBeenCalledOnce();
  expect(read().download_completed_at).toBeUndefined();
  const saved = read().vendor_output;
  expect(saved).toMatchObject({
    url: imageUrl,
    result: { taskId: "accepted" },
  });

  patch({ status: "failed", error_code: "asset_download_failed" });
  const user = {
    id: LOCAL_USER_ID,
    accessToken: "local",
    email: "local@example.test",
    userMetadata: {},
  };
  await expect(
    ctx.jobService.retrySavedOutputDownload(user, id, {
      workspaceId: LOCAL_WORKSPACE_ID,
      canvasId,
      nodeId: "image",
      jobType: "midjourney_generation",
    }),
  ).resolves.toMatchObject({ id, status: "queued" });
  expect(read().vendor_output).toEqual(saved);

  if (!retryDownload) throw new Error("Missing download fixture");
  ctx.downloadRemoteAsset = retryDownload;
  await expect(executeMidjourney(id, {}, ctx)).resolves.toMatchObject({
    asset_id: expect.any(String),
    mj_result: { taskId: "accepted" },
  });
  expect(retryDownload).toHaveBeenCalledExactlyOnceWith(
    imageUrl,
    expect.any(Object),
  );
  expect(vendor.mock.calls.map(([path]) => path)).toEqual([
    "task/accepted/fetch",
  ]);
});

it("persists the downloading stage before opening the generated asset", async () => {
  patch({ vendor_prediction_id: "accepted" });
  vi.spyOn(MidjourneyClient.prototype, "fetchTask").mockResolvedValue(
    success(),
  );
  const download = ctx.downloadRemoteAsset;
  if (!download) throw new Error("Missing download fixture");
  ctx.downloadRemoteAsset = (target, options) => {
    expect(read()).toMatchObject({
      vendor_output: { url: target },
      generation_completed_at: expect.any(String),
      result: { progress: "下载中", stage: "downloading" },
    });
    return download(target, options);
  };
  await executeMidjourney(id, {}, ctx);
});

it("reports an unapplied Remix and resumes without re-submitting the action", async () => {
  patch({
    payload: {
      operation: "action",
      remix_prompt: "new prompt",
      parent_mj_task_id: "grid",
      custom_id: "variation",
    },
  });
  const submit = vi
    .spyOn(MidjourneyClient.prototype, "submitAction")
    .mockResolvedValue({ code: 1, result: "remix-task" });
  vi.spyOn(MidjourneyClient.prototype, "fetchTask").mockResolvedValue(
    success(),
  );
  for (let attempt = 0; attempt < 2; attempt++)
    await expect(executeMidjourney(id, {}, ctx)).rejects.toThrow(
      "新提示词未应用",
    );
  expect(submit).toHaveBeenCalledOnce();
});

it("stores AV1-encoded HEIF with AVIF MIME and extension", async () => {
  const avif = await sharp({
    create: { width: 8, height: 8, channels: 3, background: "blue" },
  })
    .avif()
    .toBuffer();
  ctx.downloadRemoteAsset = vi.fn(async () => avif);
  vi.spyOn(MidjourneyClient.prototype, "submitImagine").mockResolvedValue({
    code: 1,
    result: "avif",
  });
  vi.spyOn(MidjourneyClient.prototype, "fetchTask").mockResolvedValue(
    success(),
  );
  const result = await executeMidjourney(id, {}, ctx);
  expect(result).toMatchObject({ mime_type: "image/avif" });
  expect(
    client.database.sqlite
      .prepare(
        "SELECT json_extract(data, '$.object_path') AS path FROM asset_objects WHERE id=?",
      )
      .get(result.asset_id),
  ).toMatchObject({ path: expect.stringMatching(/\.avif$/) });
});

it("marks a delayed submit failure as receipt-unknown after beginSubmission", async () => {
  const controller = new AbortController();
  ctx.signal = controller.signal;
  const error = Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
  vi.spyOn(MidjourneyClient.prototype, "submitImagine").mockRejectedValue(
    error,
  );
  await expect(executeMidjourney(id, {}, ctx)).rejects.toMatchObject({
    code: "provider_recovery_unavailable",
    message: expect.stringContaining("可能已受理并扣费"),
  });
  expect(read().generation_started_at).toBeTypeOf("string");
  expect(read().vendor_prediction_id).toBeUndefined();
});

it("persists a submission receipt after cancellation arrives in flight", async () => {
  const controller = new AbortController();
  ctx.signal = controller.signal;
  vi.spyOn(MidjourneyClient.prototype, "submitImagine").mockImplementation(
    async () => {
      controller.abort();
      return { code: 1, result: "accepted-before-cancel" };
    },
  );
  await expect(executeMidjourney(id, {}, ctx)).rejects.toThrow();
  expect(read().vendor_prediction_id).toBe("accepted-before-cancel");
});

it("retries a transient saved-output download without querying or submitting again", async () => {
  patch({
    vendor_prediction_id: "already-accepted",
    vendor_output: {
      url: `${url}/image.png`,
      result: {
        taskId: "already-accepted",
        connectionId: "mj",
        speedMode: "default",
        action: "IMAGINE",
        resultKind: "grid",
        buttons: [],
        finalPrompt: "x",
      },
    },
  });
  const transient = Object.assign(new Error("socket reset"), {
    code: "ECONNRESET",
  });
  ctx.downloadRemoteAsset = vi
    .fn()
    .mockRejectedValueOnce(transient)
    .mockResolvedValueOnce(
      await sharp({
        create: { width: 8, height: 8, channels: 3, background: "red" },
      })
        .png()
        .toBuffer(),
    );
  const fetch = vi.spyOn(MidjourneyClient.prototype, "fetchTask");
  const submit = vi.spyOn(MidjourneyClient.prototype, "submitImagine");
  await executeMidjourney(id, {}, ctx);
  expect(ctx.downloadRemoteAsset).toHaveBeenCalledTimes(2);
  expect(fetch).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it("keeps upload and validation failures before beginSubmission retryable", async () => {
  const beginSubmission = vi.fn();
  ctx.beginSubmission = beginSubmission;
  patch({ payload: { ...payload, params: { speedMode: "invalid" } } });
  await expect(executeMidjourney(id, {}, ctx)).rejects.toThrow();
  expect(beginSubmission).not.toHaveBeenCalled();
  expect(read().generation_started_at).toBeUndefined();
});

it("keeps an accepted task alive after a transient automatic Modal failure", async () => {
  vi.spyOn(MidjourneyClient.prototype, "submitImagine").mockResolvedValue({
    code: 21,
    result: "modal-task",
  });
  const modal = vi
    .spyOn(MidjourneyClient.prototype, "submitModal")
    .mockRejectedValueOnce(
      Object.assign(new Error("socket reset"), { code: "ECONNRESET" }),
    );
  vi.spyOn(MidjourneyClient.prototype, "fetchTask")
    .mockResolvedValueOnce({ status: "MODAL" } as never)
    .mockResolvedValueOnce(success());
  await expect(executeMidjourney(id, {}, ctx)).resolves.toMatchObject({
    mime_type: "image/png",
    mj_result: { taskId: "modal-task" },
  });
  expect(modal).toHaveBeenCalledOnce();
  expect(read().modal_submitted_at).toBeTypeOf("string");
  expect(read().modal_confirmed_at).toBeUndefined();
  expect(read().vendor_prediction_id).toBe("modal-task");
});

it.each([
  [
    "HTTP 408 without a supplier task ID",
    Object.assign(new Error("request timeout"), { statusCode: 408 }),
  ],
  [
    "HTTP 503 without a supplier task ID",
    Object.assign(new Error("gateway unavailable"), { statusCode: 503 }),
  ],
  ["receipt parse failure", new Error("invalid submit receipt")],
])(
  "marks %s as a receipt-unknown paid submission",
  async (_label, submitError) => {
    vi.spyOn(MidjourneyClient.prototype, "submitImagine").mockRejectedValue(
      submitError,
    );
    await expect(executeMidjourney(id, {}, ctx)).rejects.toMatchObject({
      code: "provider_recovery_unavailable",
      message: expect.stringContaining("可能已受理并扣费"),
    });
    expect(read().generation_started_at).toBeTypeOf("string");
    expect(read().vendor_prediction_id).toBeUndefined();
  },
);

it.each([{ code: 1, result: "" }, { code: 22 }])(
  "treats accepted receipts without a task ID as unknown",
  async (receipt) => {
    vi.spyOn(MidjourneyClient.prototype, "submitImagine").mockResolvedValue(
      receipt as never,
    );
    await expect(executeMidjourney(id, {}, ctx)).rejects.toMatchObject({
      code: "provider_recovery_unavailable",
      message: expect.stringContaining("可能已受理并扣费"),
    });
    expect(read().generation_started_at).toBeTypeOf("string");
    expect(read().vendor_prediction_id).toBeUndefined();
  },
);

import * as shared from "@zora/shared";

it("compiles an Imagine prompt and bot type only once before paid submission", async () => {
  const compile = vi.spyOn(shared, "compileMidjourneyPrompt");
  const submit = vi
    .spyOn(MidjourneyClient.prototype, "submitImagine")
    .mockResolvedValue({ code: 1, result: "compiled-task" });
  vi.spyOn(MidjourneyClient.prototype, "fetchTask").mockResolvedValue(
    success(),
  );
  await executeMidjourney(id, {}, ctx);
  expect(compile).toHaveBeenCalledOnce();
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ botType: expect.any(String) }),
  );
});
