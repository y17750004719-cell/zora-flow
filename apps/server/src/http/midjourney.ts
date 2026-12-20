import {
  classifyMjButton,
  compileMidjourneyPrompt,
  hasMidjourneyControlCharacters,
  midjourneyConnectionConfigSchema,
  mjParamsSchema,
  mjResultSchema,
  workflowMidjourneyOutput,
} from "@zora/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ProviderConnection, ServerEnv } from "../config/env.js";
import type { RuntimeProviderConfigStore } from "../config/runtime-provider-config.js";
import type { LocalClient, RequestAuthenticator } from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import type { WorkflowCanvasService } from "../features/canvas/workflow-canvas-service.js";
import {
  assertMidjourneyConnection,
  assertMidjourneyDownloadConnection,
  midjourneyConnectionIdentity,
  midjourneyEndpointIdentity,
} from "../features/jobs/executors/midjourney-generation.js";
import type { JobService } from "../features/jobs/job-service.js";
import { midjourneyAssetData } from "../features/midjourney/assets.js";
import { MidjourneyClient } from "../features/midjourney/client.js";
import { testProviderConnection } from "./provider-connection-test.js";
import { requireAuth } from "./route-helpers.js";
const scope = z.object({
  canvasId: z.string().uuid(),
  nodeId: z.string().min(1),
  mjRunKey: z.string().uuid(),
});
const imagine = scope
  .extend({
    prompt: z.string().min(1).max(10_000),
    params: z
      .custom<import("@zora/shared").MjParams>(
        (value) => mjParamsSchema.safeParse(value).success,
      )
      .transform((value) => mjParamsSchema.parse(value)),
  })
  .strict();
const action = scope
  .extend({
    sourceNodeId: z.string().min(1),
    sourceJobId: z.string().min(1),
    customId: z.string().min(1).max(512),
    remixPrompt: z.string().min(1).max(10_000).optional(),
  })
  .strict();
const taskRequest = z
  .object({
    canvasId: z.string().uuid(),
    nodeId: z.string().min(1),
    sourceJobId: z.string().min(1).optional(),
  })
  .strict();
export function registerMidjourneyRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    env: ServerEnv;
    store: RuntimeProviderConfigStore;
    canvasService: WorkflowCanvasService;
    viewerService: ViewerService;
    jobService: JobService;
    createUserClient: (token: string) => LocalClient;
  },
) {
  const connection = (id: string) => {
    const c = options.store
      .getActiveConnections()
      .find((c) => c.connectionId === id && c.protocol === "midjourney-proxy");
    if (!c)
      throw Object.assign(
        new Error("原 Midjourney 连接已移除，请重新选择连接。"),
        { statusCode: 400 },
      );
    return c;
  };
  const historicalConnection = (
    job: import("@zora/shared").BackgroundJob,
    accessToken: string,
  ) => {
    const c = connection(String(job.payload.connection_id));
    const legacyKey =
      job.payload.connection_identity === undefined
        ? (
            options
              .createUserClient(accessToken)
              .database.sqlite.prepare(
                "SELECT json_extract(data, '$.vendor_recovery_key') AS recoveryKey FROM background_jobs WHERE id=?",
              )
              .get(job.id) as { recoveryKey?: string } | undefined
          )?.recoveryKey
        : undefined;
    assertMidjourneyConnection(c, job.payload.connection_identity, legacyKey);
    return c;
  };
  const route = (
    path: string,
    handler: (
      body: unknown,
      user: NonNullable<
        Awaited<ReturnType<RequestAuthenticator["authenticate"]>>
      >,
      params: unknown,
    ) => Promise<unknown>,
    status = 200,
  ) => {
    app.post(path, async (request, reply) => {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      try {
        return reply
          .code(status)
          .send(await handler(request.body, user, request.params));
      } catch (error) {
        const e = error as { statusCode?: number; message?: string };
        return reply
          .code(
            e.statusCode && e.statusCode >= 400 && e.statusCode < 600
              ? e.statusCode
              : 400,
          )
          .send({
            message:
              error instanceof z.ZodError
                ? "Midjourney 参数校验失败。"
                : (e.message ?? "Midjourney 请求失败。"),
          });
      }
    });
  };
  app.get("/api/midjourney/connections", async (request, reply) => {
    const user = await requireAuth(options.auth, request, reply);
    if (!user) return reply;
    return {
      connections: options.store
        .getActiveConnections()
        .filter((c) => c.protocol === "midjourney-proxy")
        .map((c) => ({
          connectionId: c.connectionId,
          providerId: c.providerId,
          displayName: c.displayName ?? c.providerId,
          defaultSpeedMode: c.midjourneyConfig?.defaultSpeedMode ?? "default",
        })),
    };
  });
  route("/api/midjourney/test-connection", async (body) => {
    const p = z
      .object({
        connectionId: z.string().optional(),
        baseUrl: z.string().url().optional(),
        apiKey: z
          .string()
          .min(1)
          .regex(/^[^\r\n]+$/)
          .optional(),
        midjourneyConfig: z
          .custom<import("@zora/shared").MidjourneyConnectionConfig>(
            (value) =>
              midjourneyConnectionConfigSchema.safeParse(value).success,
          )
          .transform((value) => midjourneyConnectionConfigSchema.parse(value))
          .optional(),
      })
      .strict()
      .parse(body);
    const c: ProviderConnection =
      p.apiKey && p.baseUrl
        ? {
            connectionId: "temporary",
            providerId: "midjourney",
            protocol: "midjourney-proxy",
            baseUrl: p.baseUrl,
            apiKey: p.apiKey,
            midjourneyConfig: p.midjourneyConfig,
            enabled: true,
            capabilities: [],
            models: [],
          }
        : connection(p.connectionId ?? "");
    const result = await testProviderConnection(
      c,
      c.connectionId === "temporary" ? undefined : new URL(c.baseUrl).origin,
    );
    if (!result.ok)
      throw Object.assign(new Error(result.message), {
        statusCode: result.httpStatus ?? 502,
      });
    return result;
  });
  route(
    "/api/midjourney/jobs/imagine",
    async (body, user) => {
      const p = imagine.parse(body);
      const canvas = await options.canvasService.getCanvas(user, p.canvasId);
      const node = canvas.content.nodes.find(
        (n) =>
          n.id === p.nodeId &&
          (n.type === "image-generator" || n.type === "midjourney-generator"),
      );
      if (!node || node.data.mjRunKey !== p.mjRunKey)
        throw new Error("请先保存 Midjourney 节点及运行请求。");
      const c = connection(p.params.connectionId ?? "");
      const { workspace } = await options.viewerService.ensureViewer(user);
      const refs = [
        ...new Set(
          [...p.params.srefItems, ...p.params.consistencyRefs]
            .filter((r) => r.kind === "asset")
            .map((r) => r.value),
        ),
      ];
      const client = options.createUserClient(user.accessToken);
      await Promise.all(
        [...refs, ...p.params.imageRefs].map((id) =>
          midjourneyAssetData(client, options.env, id, workspace.id, user.id),
        ),
      );
      compileMidjourneyPrompt({
        prompt: p.prompt,
        params: p.params,
        resolvedAssetUrls: Object.fromEntries(
          refs.map((id) => [id, "https://asset-validation.invalid/image.png"]),
        ),
        allowOrigin: new URL(c.baseUrl).origin,
      });
      const job = await options.jobService.createJob(user, {
        workspaceId: workspace.id,
        projectId: canvas.projectId,
        canvasId: canvas.id,
        jobType: "midjourney_generation",
        idempotencyKey: p.mjRunKey,
        strictIdempotency: true,
        payload: {
          operation: "imagine",
          node_id: node.id,
          connection_id: c.connectionId,
          connection_identity: midjourneyConnectionIdentity(c),
          connection_endpoint_identity: midjourneyEndpointIdentity(c),
          prompt: p.prompt,
          params: {
            ...p.params,
            speedMode:
              p.params.speedMode === "default"
                ? (c.midjourneyConfig?.defaultSpeedMode ?? "default")
                : p.params.speedMode,
          },
        },
      });
      return { job };
    },
    201,
  );
  route(
    "/api/midjourney/jobs/action",
    async (body, user) => {
      const p = action.parse(body);
      const canvas = await options.canvasService.getCanvas(user, p.canvasId);
      const source = canvas.content.nodes.find((n) => n.id === p.sourceNodeId);
      const node = canvas.content.nodes.find(
        (n) =>
          n.id === p.nodeId &&
          n.type === "midjourney-result" &&
          n.data.mjRunKey === p.mjRunKey,
      );
      if (
        !node ||
        node.data.mjAction?.sourceNodeId !== p.sourceNodeId ||
        node.data.mjAction.sourceJobId !== p.sourceJobId ||
        node.data.mjAction.customId !== p.customId ||
        node.data.mjAction.remixPrompt !== p.remixPrompt
      )
        throw new Error("Midjourney 来源无法确认，请从原结果重新发起。");
      const sourceJob = await options.jobService.getJob(user, p.sourceJobId);
      const result =
        sourceJob?.canvas_id === canvas.id &&
        sourceJob.job_type === "midjourney_generation" &&
        sourceJob.payload.node_id === source?.id &&
        sourceJob.status === "succeeded"
          ? mjResultSchema.parse(sourceJob.result?.mj_result)
          : undefined;
      const button = result?.buttons.find((b) => b.customId === p.customId);
      if (
        !node ||
        !source ||
        !result ||
        !button ||
        !classifyMjButton(button).supported ||
        !canvas.content.edges.some(
          (e) =>
            e.source === source.id &&
            e.target === node.id &&
            e.targetHandle === "lineage",
        )
      )
        throw new Error("Midjourney 来源、血缘或动作按钮无效。");
      const c = historicalConnection(sourceJob, user.accessToken);
      if (
        p.remixPrompt &&
        (!classifyMjButton(button).remix ||
          hasMidjourneyControlCharacters(p.remixPrompt))
      )
        throw new Error("改词包含控制字符。");
      const { workspace } = await options.viewerService.ensureViewer(user);
      const params = mjParamsSchema.parse({
        ...mjParamsSchema.parse(sourceJob.payload.params),
        connectionId: c.connectionId,
        speedMode: result.speedMode,
      });
      const job = await options.jobService.createJob(user, {
        workspaceId: workspace.id,
        projectId: canvas.projectId,
        canvasId: canvas.id,
        jobType: "midjourney_generation",
        idempotencyKey: p.mjRunKey,
        strictIdempotency: true,
        payload: {
          operation: "action",
          node_id: node.id,
          connection_id: c.connectionId,
          connection_identity: midjourneyConnectionIdentity(c),
          connection_endpoint_identity: midjourneyEndpointIdentity(c),
          params,
          source_job_id: sourceJob.id,
          parent_mj_task_id: result.taskId,
          parent_final_prompt: result.finalPrompt,
          custom_id: button.customId,
          source_button_label: button.label,
          result_kind: classifyMjButton(button).single ? "single" : "grid",
          ...(p.remixPrompt ? { remix_prompt: p.remixPrompt } : {}),
        },
      });
      return { job };
    },
    201,
  );
  route(
    "/api/midjourney/jobs/:jobId/retry-download",
    async (body, user, params) => {
      const { jobId } = z.object({ jobId: z.string().uuid() }).parse(params);
      const { canvasId, nodeId } = scope
        .omit({ mjRunKey: true })
        .strict()
        .parse(body);
      const { workspace } = await options.viewerService.ensureViewer(user);
      const canvas = await options.canvasService.getCanvas(user, canvasId);
      if (
        !canvas.content.nodes.some(
          (node) =>
            node.id === nodeId &&
            [
              "image-generator",
              "midjourney-generator",
              "midjourney-result",
            ].includes(node.type ?? ""),
        )
      )
        throw Object.assign(new Error("任务节点不存在或无权操作。"), {
          statusCode: 404,
        });
      const job = await options.jobService.retrySavedOutputDownload(
        user,
        jobId,
        {
          workspaceId: workspace.id,
          canvasId: canvas.id,
          nodeId,
          jobType: "midjourney_generation",
          validateJob: (row) => {
            const payload = row.payload as Record<string, unknown>;
            const output = row.vendor_output as { result?: unknown };
            const result = mjResultSchema.parse(output.result);
            assertMidjourneyDownloadConnection(
              connection(String(payload.connection_id)),
              payload.connection_endpoint_identity,
              result.connectionId,
            );
          },
        },
      );
      return { job };
    },
  );
  route("/api/midjourney/seed", async (body, user) => {
    const p = taskRequest.parse(body);
    const canvas = await options.canvasService.getCanvas(user, p.canvasId);
    const node = canvas.content.nodes.find((n) => n.id === p.nodeId);
    if (!node) throw new Error("Midjourney 结果不可用。");
    const selected = workflowMidjourneyOutput(node.data);
    const jobId = p.sourceJobId ?? selected?.jobId;
    if (!jobId) throw new Error("Midjourney 结果不可用。");
    const job = await options.jobService.getJob(user, jobId);
    if (
      job.job_type !== "midjourney_generation" ||
      job.status !== "succeeded" ||
      job.canvas_id !== canvas.id ||
      job.payload.node_id !== node.id ||
      (jobId !== selected?.jobId &&
        !node.data.outputs?.some((output) => output.jobId === jobId))
    )
      throw new Error("Midjourney 任务归属不匹配。");
    const old = mjResultSchema.parse(job.result?.mj_result);
    const seed =
      typeof old.seed === "number"
        ? old.seed
        : await new MidjourneyClient(
            historicalConnection(job, user.accessToken),
            old.speedMode,
          ).fetchImageSeed(old.taskId);
    const { error } = await options
      .createUserClient(user.accessToken)
      .from("background_jobs")
      .update({ result: { ...job.result, mj_result: { ...old, seed } } })
      .eq("id", job.id);
    if (error) throw new Error("Seed 缓存保存失败。");
    return { seed };
  });
  route("/api/midjourney/upload-images", async (body, user) => {
    const p = z
      .object({
        connectionId: z.string(),
        assetIds: z.array(z.string().uuid()).min(1).max(5),
      })
      .strict()
      .parse(body);
    const { workspace } = await options.viewerService.ensureViewer(user);
    const images = await Promise.all(
      p.assetIds.map((id) =>
        midjourneyAssetData(
          options.createUserClient(user.accessToken),
          options.env,
          id,
          workspace.id,
          user.id,
        ),
      ),
    );
    return {
      urls: await new MidjourneyClient(
        connection(p.connectionId),
      ).uploadDiscordImages(images),
    };
  });
  app.post<{ Params: { jobId: string } }>(
    "/api/midjourney/jobs/:jobId/modal",
    async (request, reply) => {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;
      try {
        const { prompt } = z
          .object({
            prompt: z
              .string()
              .min(1)
              .max(10_000)
              .refine((prompt) => !hasMidjourneyControlCharacters(prompt)),
          })
          .strict()
          .parse(request.body);
        const job = await options.jobService.getJob(user, request.params.jobId);
        if (
          job.job_type !== "midjourney_generation" ||
          job.status !== "running" ||
          !job.vendor_prediction_id
        )
          throw new Error("任务未处于可确认状态。");
        const database = options.createUserClient(user.accessToken).database;
        const c = historicalConnection(job, user.accessToken);
        const params = mjParamsSchema.parse(job.payload.params);
        const client = new MidjourneyClient(
          c,
          job.payload.connection_identity === undefined &&
            params.speedMode === "default"
            ? (c.midjourneyConfig?.defaultSpeedMode ?? "default")
            : params.speedMode,
        );
        if (
          (await client.fetchTask(job.vendor_prediction_id)).status !== "MODAL"
        )
          throw new Error("任务未等待 Modal。");
        const claimed = await database.withWriteLock(
          () =>
            database.sqlite
              .prepare(
                "UPDATE background_jobs SET data=json_patch(data,?) WHERE id=? AND json_extract(data,'$.status')='running' AND json_extract(data,'$.modal_submitted_at') IS NULL",
              )
              .run(
                JSON.stringify({
                  modal_submitted_at: new Date().toISOString(),
                }),
                job.id,
              ).changes,
        );
        if (!claimed)
          return reply
            .code(409)
            .send({ message: "Modal 已确认，请等待远端结果。" });
        const response = await client.submitModal({
          taskId: job.vendor_prediction_id,
          prompt,
        });
        if (![1, 22].includes(response.code))
          throw new Error("Modal 确认失败。");
        await database.withWriteLock(() =>
          database.sqlite
            .prepare(
              "UPDATE background_jobs SET data=json_patch(data,?) WHERE id=?",
            )
            .run(
              JSON.stringify({ modal_confirmed_at: new Date().toISOString() }),
              job.id,
            ),
        );
        return response;
      } catch {
        return reply.code(400).send({ message: "Midjourney Modal 确认失败。" });
      }
    },
  );
}
