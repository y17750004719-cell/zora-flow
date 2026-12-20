import { isDeepStrictEqual } from "node:util";
import { runningHubClient } from "@zora/addon-runninghub/client";
import type { ImageActionKind, ImageExpandPadding } from "@zora/addon-sdk";
import type { AddonConnection } from "@zora/addon-sdk";
import {
  ImageExpandInputError,
  validateExpandAssets,
} from "@zora/addon-sdk/image-expand";
import type Database from "better-sqlite3";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { connection, workflowNodeDescriptor } from "../addon.js";
import {
  type Definition,
  expandPaddingSchema,
  imageActionSourceSchema,
  isMedia,
  isSingleImageAction,
  mappedActionInputs,
  scalar,
  validateValues,
} from "../workflow.js";
import {
  type DefinitionRouteOptions,
  registerDefinitionRoutes,
} from "./definitions.js";
import { ensureRunningHubSchema } from "./schema.js";

type RunningHubUser = {
  accessToken: string;
  email: string;
  id: string;
  userMetadata: Record<string, unknown>;
};
type AdminClient = {
  database: {
    sqlite: Database.Database;
    withWriteLock<T>(operation: () => T | Promise<T>): Promise<T>;
  };
};
type RunningHubProviderStore = {
  getConnections(): (AddonConnection & {
    apiKey?: string;
    enabled: boolean;
  })[];
  getActiveConnections(): (AddonConnection & {
    apiKey?: string;
    enabled: boolean;
  })[];
  isAddonEnabled(id: string): boolean;
};
type RunningHubRequestAuthenticator = {
  authenticate(
    request: Pick<FastifyRequest, "headers">,
  ): Promise<RunningHubUser | null>;
};
type RunningHubJobService = {
  getJob(
    user: RunningHubUser,
    jobId: string,
  ): Promise<{
    project_id: string | null;
    payload: Record<string, unknown>;
  }>;
  createJob(
    user: RunningHubUser,
    input: {
      workspaceId: string;
      jobType: "workflow_run";
      projectId: string;
      canvasId: string;
      idempotencyKey: string;
      strictIdempotency?: boolean;
      payload: Record<string, unknown>;
    },
  ): Promise<unknown>;
};
const conflict = (message: string) =>
  Object.assign(new Error(message), { statusCode: 409 });
const run = z
  .object({
    definitionId: z.string().uuid(),
    revision: z.number().int().positive(),
    node_id: z.string().min(1).max(200),
    project_id: z.string().uuid(),
    canvas_id: z.string().uuid(),
    inputs: z.record(z.string(), scalar),
    idempotency_key: z.string().uuid(),
    image_action: z
      .enum(["cutout", "erase", "repaint", "expand", "upscale"])
      .optional(),
    expand: expandPaddingSchema.optional(),
  })
  .refine(
    (body) => (body.image_action === "expand") === (body.expand !== undefined),
  );
export type RunningHubRouteOptions = Omit<DefinitionRouteOptions, "store"> & {
  auth: RunningHubRequestAuthenticator;
  connectionFetch?: (
    connection: import("@zora/addon-sdk").AddonConnection,
  ) => typeof fetch;
  store: RunningHubProviderStore;
  getAdminClient: () => AdminClient;
  jobService: RunningHubJobService;
  ownsWorkflowImage?(
    node: WorkflowContent["nodes"][number],
    assetId: string,
    compositeOnly: boolean,
  ): boolean;
  readImageToolInput(user: RunningHubUser, assetId: string): Promise<Buffer>;
  getImageActions(
    user: RunningHubUser,
  ): Promise<Partial<Record<ImageActionKind, unknown>> | undefined>;
};

type WorkflowContent = {
  nodes: {
    id: string;
    type: string;
    data: Record<string, unknown>;
  }[];
  edges: {
    source: string;
    target: string;
    targetHandle?: string | null;
  }[];
};

function workflowImageAsset(node: WorkflowContent["nodes"][number]) {
  if (node.type === "layer-frame") {
    const layers = node.data.layers;
    return Array.isArray(layers) &&
      layers.some((layer) => layer && layer.visible !== false)
      ? node.data.assetId
      : undefined;
  }
  const outputs = Array.isArray(node.data.outputs)
    ? (node.data.outputs as Record<string, unknown>[])
    : [];
  const output = outputs.find((item) => item.id === node.data.currentOutputId);
  return node.type === "image-input"
    ? node.data.assetId
    : typeof output?.mimeType === "string" &&
        output.mimeType.startsWith("image/")
      ? output.assetId
      : undefined;
}

function connectedWorkflowImages(content: WorkflowContent, nodeId: string) {
  const bound: Record<string, string> = {};
  for (const edge of content.edges.filter((item) => item.target === nodeId)) {
    const source = content.nodes.find((item) => item.id === edge.source);
    const asset = source && workflowImageAsset(source);
    if (!edge.targetHandle || typeof asset !== "string" || !asset)
      throw new Error("上游节点需要选择一张图片。");
    bound[edge.targetHandle] = asset;
  }
  return bound;
}

export function registerRunningHub(
  app: FastifyInstance,
  options: RunningHubRouteOptions,
) {
  ensureRunningHubSchema(options.getAdminClient().database.sqlite);
  app.register(
    async (api) => {
      api.addHook("onRequest", async (req, reply) => {
        if (!(await options.auth.authenticate(req)))
          return reply.code(401).send({ message: "请先登录。" });
      });
      api.setErrorHandler(
        (err: Error & { statusCode?: number }, _req, reply) => {
          const status =
            err instanceof z.ZodError ? 400 : (err.statusCode ?? 400);
          reply.code(status).send({
            ...(err instanceof ImageExpandInputError ? { code: err.code } : {}),
            message:
              err instanceof z.ZodError
                ? "字段或远端响应格式无效。"
                : err.message,
          });
        },
      );
      const db = () => options.getAdminClient().database.sqlite;
      function client() {
        const stored = options.store
          .getConnections()
          .find((item) => item.connectionId === connection.connectionId);
        if (
          !stored?.apiKey ||
          !stored.enabled ||
          !options.store.isAddonEnabled("runninghub")
        )
          throw conflict("请启用 RunningHub 并保存 API Key。");
        return runningHubClient(
          stored.apiKey,
          options.connectionFetch?.(stored),
        );
      }
      registerDefinitionRoutes(api, options, db, client);
      api.post("/run", async (req) => {
        const user = await options.auth.authenticate(req);
        if (!user) throw new Error("请先登录。");
        const body = run.parse(req.body);
        const previous = db()
          .prepare(
            "SELECT id FROM background_jobs WHERE workspace_id=? AND canvas_id=? AND job_type='workflow_run' AND json_extract(data,'$.created_by')=? AND json_extract(data,'$.idempotency_key')=?",
          )
          .get(
            options.workspaceId,
            body.canvas_id,
            user.id,
            body.idempotency_key,
          ) as { id: string } | undefined;
        if (previous) {
          const job = await options.jobService.getJob(user, previous.id);
          const saved = job.payload.definition as Definition;
          const savedAction = job.payload.image_action as
            | { kind?: string; expand?: ImageExpandPadding }
            | undefined;
          if (
            job.project_id !== body.project_id ||
            job.payload.node_id !== body.node_id ||
            saved.id !== body.definitionId ||
            saved.revision !== body.revision ||
            savedAction?.kind !== body.image_action ||
            !isDeepStrictEqual(savedAction?.expand, body.expand) ||
            !isDeepStrictEqual(job.payload.inputs, body.inputs)
          )
            throw conflict("本次提交与已保存的任务参数不同。");
          return { job };
        }
        client();
        const row = db()
          .prepare(
            "SELECT r.data FROM rh_definitions d JOIN rh_revisions r ON d.id=r.id WHERE d.workspace=? AND d.id=? AND r.revision=? AND d.archived=0 AND (? = 0 OR r.revision=d.revision)",
          )
          .get(
            options.workspaceId,
            body.definitionId,
            body.revision,
            Number(Boolean(body.image_action)),
          ) as { data: string } | undefined;
        if (!row) throw conflict("RunningHub 定义版本不可用或已归档。");
        const definition = JSON.parse(row.data) as Definition;
        const canvas = db()
          .prepare(
            `SELECT c.data FROM canvases c JOIN projects p ON p.id=c.project_id
             WHERE c.id=? AND c.project_id=? AND c.deleted_at IS NULL
               AND p.workspace_id=? AND p.deleted_at IS NULL`,
          )
          .get(body.canvas_id, body.project_id, options.workspaceId) as
          | { data: string }
          | undefined;
        if (!canvas)
          throw Object.assign(new Error("画布不存在或无权访问。"), {
            statusCode: 404,
          });
        const content = JSON.parse(canvas.data).content as
          | WorkflowContent
          | undefined;
        const node = content?.nodes.find((item) => item.id === body.node_id);
        if (!content || !node) throw conflict("请先保存当前画布。");
        let imageAction:
          | {
              kind: ImageActionKind;
              imageAssetId: string;
              maskAssetId?: string | undefined;
              imageSlot?: string | undefined;
              maskSlot?: string | undefined;
              expand?: ImageExpandPadding | undefined;
              maskFormat?: "transparent-brush" | "white-brush" | undefined;
            }
          | undefined;
        if (body.image_action) {
          const actions = await options.getImageActions(user);
          const action = z
            .object({
              kind: z.literal(body.image_action),
              imageAssetId: z.string().uuid(),
              sourceNodeId: z.string(),
              maskAssetId: z.string().uuid().optional(),
              expand: expandPaddingSchema.optional(),
              params: z.record(z.string().min(1).max(256), scalar).optional(),
              note: z.string().trim().max(2000).optional(),
              runKey: z.literal(body.idempotency_key),
              source: z.object({ type: z.literal("runninghub") }).optional(),
            })
            .safeParse(node.data.imageAction);
          const source =
            action.success &&
            content.nodes.find((item) => item.id === action.data.sourceNodeId);
          if (
            node.type !== "image-input" ||
            !action.success ||
            !source ||
            source.id === node.id ||
            node.data.assetId ||
            ((body.expand || isSingleImageAction(body.image_action)) &&
              action.data.maskAssetId) ||
            !isDeepStrictEqual(action.data.expand, body.expand) ||
            (body.image_action !== "upscale" &&
              action.data.params !== undefined)
          )
            throw conflict("图片工具结果节点已更改，请重新提交。");
          const sources =
            source.type === "image-preview"
              ? content.edges
                  .filter((edge) => edge.target === source.id)
                  .map((edge) =>
                    content.nodes.find((node) => node.id === edge.source),
                  )
              : [source];
          if (
            !sources.some(
              (node) =>
                node &&
                (options.ownsWorkflowImage?.(
                  node,
                  action.data.imageAssetId,
                  body.image_action === "upscale",
                ) ??
                  workflowImageAsset(node) === action.data.imageAssetId),
            )
          )
            throw conflict("原图已更改，请重新提交。");
          if (
            !isSingleImageAction(body.image_action) &&
            action.data.maskAssetId === action.data.imageAssetId
          )
            throw conflict("蒙版必须是单独的图片素材。");
          const bound = imageActionSourceSchema.safeParse(
            actions?.[body.image_action],
          ).data;
          if (
            bound?.definitionId !== definition.id ||
            bound.revision !== definition.revision
          )
            throw conflict("图片工具绑定已更改，请重新提交。");
          const expected = mappedActionInputs(
            body.image_action,
            bound,
            definition,
            action.data.imageAssetId,
            action.data.maskAssetId,
            action.data.note,
            body.image_action === "upscale" ? action.data.params : undefined,
          );
          if (!isDeepStrictEqual(expected, body.inputs))
            throw conflict("图片工具绑定或参数已更改，请重新提交。");
          if (body.expand) {
            try {
              const original = await options.readImageToolInput(
                user,
                action.data.imageAssetId,
              );
              await validateExpandAssets(original, body.expand);
            } catch (error) {
              if (error instanceof ImageExpandInputError) throw error;
              throw new ImageExpandInputError();
            }
          }
          imageAction = {
            kind: body.image_action,
            imageAssetId: action.data.imageAssetId,
            ...(body.expand
              ? {
                  expand: body.expand,
                  imageSlot: bound.map.image,
                  maskSlot: bound.map.mask,
                }
              : { maskAssetId: action.data.maskAssetId }),
            ...(body.image_action === "erase"
              ? { maskFormat: bound.map.maskFormat }
              : {}),
          };
        } else {
          validateValues(definition.fields, body.inputs);
          if (
            node.type !== workflowNodeDescriptor.type ||
            node.data.definitionId !== definition.id ||
            node.data.revision !== definition.revision
          )
            throw conflict("请保存当前画布和 RunningHub 定义版本后重试。");
          const connected = connectedWorkflowImages(content, body.node_id);
          for (const [slot, asset] of Object.entries(connected)) {
            if (
              !definition.fields.some(
                (field) => field.slotId === slot && isMedia(field),
              ) ||
              body.inputs[slot] !== asset
            )
              throw conflict("上游图片或端口已改变，请重新运行。");
          }
        }
        for (const field of definition.fields.filter(
          (item) => item.kind === "image" || item.kind === "image-url",
        )) {
          const asset = body.inputs[field.slotId];
          if (
            asset &&
            !db()
              .prepare(
                "SELECT 1 FROM asset_objects WHERE id=? AND workspace_id=? AND deleted_at IS NULL AND json_extract(data,'$.mime_type') LIKE 'image/%'",
              )
              .get(asset, options.workspaceId)
          )
            throw new Error("输入素材不可用。");
        }
        return {
          job: await options.jobService.createJob(user, {
            workspaceId: options.workspaceId,
            jobType: "workflow_run",
            strictIdempotency: true,
            projectId: body.project_id,
            canvasId: body.canvas_id,
            idempotencyKey: body.idempotency_key,
            payload: {
              node_id: body.node_id,
              definition,
              inputs: body.inputs,
              ...(imageAction ? { image_action: imageAction } : {}),
            },
          }),
        };
      });
    },
    { prefix: "/api/runninghub" },
  );
}
