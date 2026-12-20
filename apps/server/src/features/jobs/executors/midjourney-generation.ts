import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  compileMidjourneyPrompt,
  mjButtonSchema,
  mjParamsSchema,
  mjResultSchema,
} from "@zora/shared";
import sharp from "sharp";
import type { ProviderConnection } from "../../../config/env.js";
import { structuredLogger } from "../../../utils/structured-logger.js";
import { midjourneyAssetData } from "../../midjourney/assets.js";
import { MidjourneyClient } from "../../midjourney/client.js";
import { type JobExecutor, registerExecutor } from "../job-executor.js";
import {
  RemoteDownloadError,
  downloadRemoteImageSafely,
} from "../safe-image-download.js";
import {
  PROVIDER_WAIT_MS,
  executorHeartbeat,
  findGeneratedAsset,
  predictionFields,
  retryTransientDownload,
  writeGeneratedBuffer,
} from "./executor-shared.js";
export function midjourneyRecoveryKey(connection: {
  connectionId: string;
  baseUrl: string;
  apiKey?: string;
  midjourneyConfig?: unknown;
}) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        connection.connectionId,
        connection.baseUrl,
        connection.apiKey,
        connection.midjourneyConfig,
      ]),
    )
    .digest("hex");
}
export function midjourneyConnectionIdentity(connection: ProviderConnection) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        connection.connectionId,
        connection.baseUrl,
        connection.apiKey,
        connection.midjourneyConfig?.authMode ?? "bearer",
        connection.proxy?.mode ?? "inherit",
        connection.proxy?.url,
      ]),
    )
    .digest("hex");
}

export function assertMidjourneyConnection(
  connection: ProviderConnection,
  identity: unknown,
  legacyKey: unknown,
) {
  if (
    identity === undefined
      ? legacyKey !== midjourneyRecoveryKey(connection)
      : identity !== midjourneyConnectionIdentity(connection)
  )
    throw new Error("Midjourney 连接已变更或无法确认，请核对远端任务。");
}

export function midjourneyEndpointIdentity(connection: ProviderConnection) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        connection.connectionId,
        connection.baseUrl,
        connection.apiKey,
        connection.midjourneyConfig?.authMode ?? "bearer",
      ]),
    )
    .digest("hex");
}

export function assertMidjourneyDownloadConnection(
  connection: ProviderConnection,
  endpointIdentity: unknown,
  outputConnectionId: unknown,
) {
  if (
    outputConnectionId !== connection.connectionId ||
    (endpointIdentity !== undefined &&
      endpointIdentity !== midjourneyEndpointIdentity(connection))
  )
    throw Object.assign(
      new Error("Midjourney 连接已变更或无法确认，无法重新下载。"),
      { statusCode: 400 },
    );
}

export const executeMidjourney: JobExecutor = async (jobId, _envelope, ctx) => {
  const heartbeat = executorHeartbeat(ctx, 180);
  const admin = ctx.getAdminClient();
  const read = async () => {
    const { data, error } = await admin
      .from("background_jobs")
      .select("*")
      .eq("id", jobId)
      .single();
    if (error || !data) throw new Error("Midjourney 任务记录不可读。");
    return data as Record<string, unknown>;
  };
  const save = async (fields: Record<string, unknown>) => {
    const { error } = await admin
      .from("background_jobs")
      .update(fields)
      .eq("id", jobId);
    if (error) {
      structuredLogger.error("midjourney_state_save_failed", {
        jobId,
        message: error.message,
      });
      throw new Error("Midjourney 恢复状态保存失败。");
    }
  };
  try {
    let job = await read();
    const payload = job.payload as Record<string, unknown>;
    const connection = ctx.env.providerConnections.find(
      (c) =>
        c.connectionId === payload.connection_id &&
        c.protocol === "midjourney-proxy" &&
        c.enabled &&
        c.apiKey,
    );
    if (!connection)
      throw new Error("原 Midjourney 连接已移除，请重新选择连接。");
    let output:
      | { url: string; result: ReturnType<typeof mjResultSchema.parse> }
      | undefined;
    if (job.vendor_output) {
      const saved = job.vendor_output as { url?: unknown; result?: unknown };
      const result = mjResultSchema.parse(saved.result);
      if (typeof saved.url !== "string" || !saved.url.trim())
        throw new Error("已保存的 Midjourney 图片地址无效。");
      assertMidjourneyDownloadConnection(
        connection,
        payload.connection_endpoint_identity,
        result.connectionId,
      );
      output = { url: saved.url, result };
      await save({ result: { progress: "下载中", stage: "downloading" } });
    } else {
      if (
        (job.result as { stage?: unknown } | undefined)?.stage === "downloading"
      )
        throw Object.assign(
          new Error("远端图片链接已失效，请核对远端任务或重新生成。"),
          { code: "asset_download_expired" },
        );
      assertMidjourneyConnection(
        connection,
        payload.connection_identity,
        job.vendor_recovery_key,
      );
      const recoveryKey =
        payload.connection_identity === undefined
          ? midjourneyRecoveryKey(connection)
          : midjourneyConnectionIdentity(connection);
      const params = mjParamsSchema.parse(payload.params);
      const speed =
        payload.connection_identity === undefined &&
        params.speedMode === "default"
          ? (connection.midjourneyConfig?.defaultSpeedMode ?? "default")
          : params.speedMode;
      const client = new MidjourneyClient(connection, speed);
      let finalPrompt = String(payload.parent_final_prompt ?? "");
      const modal = async (taskId: string, prompt: string) => {
        // Persist intent before sending. An uncertain modal receipt requires manual reconciliation, never automatic replay.
        const database = admin.database;
        const claimed = await database.withWriteLock(
          () =>
            database.sqlite
              .prepare(
                "UPDATE background_jobs SET data=json_patch(data,?) WHERE id=? AND json_extract(data,'$.modal_submitted_at') IS NULL",
              )
              .run(
                JSON.stringify({
                  modal_submitted_at: new Date().toISOString(),
                }),
                jobId,
              ).changes,
        );
        if (!claimed) return;
        const response = await client.submitModal({ taskId, prompt });
        if (![1, 22].includes(response.code))
          throw new Error(
            client.redact(
              response.description ?? "Midjourney Modal 确认失败。",
            ),
          );
        await save({ modal_confirmed_at: new Date().toISOString() });
      };
      if (!job.vendor_output && !job.vendor_prediction_id) {
        if (job.generation_started_at)
          throw Object.assign(
            new Error("提交回执缺失，请先核对远端任务，避免重复计费。"),
            { code: "provider_recovery_unavailable" },
          );
        const imageIds =
          payload.operation === "imagine" ? params.imageRefs : [];
        const base64Array = await Promise.all(
          imageIds.map((id) =>
            midjourneyAssetData(
              admin,
              ctx.env,
              id,
              String(job.workspace_id),
              String(job.created_by),
            ),
          ),
        );
        const assetIds =
          payload.operation === "imagine"
            ? [
                ...new Set(
                  [...params.srefItems, ...params.consistencyRefs]
                    .filter((r) => r.kind === "asset")
                    .map((r) => r.value),
                ),
              ]
            : [];
        const uploaded = assetIds.length
          ? await client.uploadDiscordImages(
              await Promise.all(
                assetIds.map((id) =>
                  midjourneyAssetData(
                    admin,
                    ctx.env,
                    id,
                    String(job.workspace_id),
                    String(job.created_by),
                  ),
                ),
              ),
              ctx.signal,
            )
          : [];
        let compiledPrompt:
          | ReturnType<typeof compileMidjourneyPrompt>
          | undefined;
        if (payload.operation === "imagine")
          compiledPrompt = compileMidjourneyPrompt({
            prompt: String(payload.prompt),
            params,
            resolvedAssetUrls: Object.fromEntries(
              assetIds.map((id, i) => [id, uploaded[i] ?? ""]),
            ),
            hasImagePrompts: base64Array.length > 0,
            allowOrigin: new URL(connection.baseUrl).origin,
          });
        if (compiledPrompt) finalPrompt = compiledPrompt.compiledPrompt;
        if (ctx.beginSubmission)
          await ctx.beginSubmission("midjourney-proxy", recoveryKey);
        else
          await ctx.jobService.beginProviderSubmission(
            jobId,
            "midjourney-proxy",
            recoveryKey,
          );
        await save({ compiled_prompt: finalPrompt });
        let response: Awaited<ReturnType<MidjourneyClient["submitImagine"]>>;
        try {
          response =
            payload.operation === "action"
              ? await client.submitAction({
                  taskId: String(payload.parent_mj_task_id),
                  customId: String(payload.custom_id),
                  chooseSameChannel: true,
                })
              : await client.submitImagine({
                  prompt: finalPrompt,
                  base64Array,
                  botType: compiledPrompt?.botType ?? "MID_JOURNEY",
                });
        } catch (error) {
          const status = Number((error as { statusCode?: number })?.statusCode);
          if (status >= 400 && status < 500 && status !== 408) throw error;
          throw Object.assign(
            new Error(
              `Midjourney 提交回执未知，任务可能已受理并扣费。请核对远端任务，避免直接重试。${error instanceof Error ? ` ${client.redact(error.message)}` : ""}`,
            ),
            { code: "provider_recovery_unavailable", cause: error },
          );
        }
        if (![1, 21, 22].includes(response.code))
          throw new Error(
            client.redact(response.description ?? "Midjourney 提交失败。"),
          );
        if (typeof response.result !== "string" || !response.result)
          throw Object.assign(
            new Error(
              "Midjourney 提交回执缺少任务编号，任务可能已受理并扣费。请先核对远端任务，避免直接重试。",
            ),
            { code: "provider_recovery_unavailable" },
          );
        await save(predictionFields(response.result));
        if (response.code === 21) {
          try {
            await modal(
              response.result,
              String(
                payload.remix_prompt ||
                  response.properties?.finalPrompt ||
                  finalPrompt,
              ),
            );
          } catch (error) {
            structuredLogger.warn("midjourney_auto_modal_failed", {
              jobId,
              taskId: response.result,
              message: client.redact(
                error instanceof Error ? error.message : String(error),
              ),
            });
          }
        }
        job = await read();
      }
      const taskId = String(job.vendor_prediction_id);
      const deadline =
        Date.parse(
          String(job.vendor_prediction_created_at ?? new Date().toISOString()),
        ) + PROVIDER_WAIT_MS;
      while (!output && Date.now() < deadline) {
        ctx.signal?.throwIfAborted();
        let task: Awaited<ReturnType<MidjourneyClient["fetchTask"]>>;
        try {
          task = await client.fetchTask(taskId, ctx.signal);
        } catch (error) {
          if (
            ctx.signal?.aborted ||
            [401, 403, 404].includes(
              Number((error as { statusCode?: number }).statusCode),
            )
          )
            throw error;
          await delay(
            3000,
            undefined,
            ctx.signal ? { signal: ctx.signal } : {},
          );
          continue;
        }
        if (task.status === "FAILURE")
          throw new Error(
            client.redact(task.failReason ?? "Midjourney 生成失败。"),
          );
        if (task.status === "MODAL") {
          try {
            await modal(
              taskId,
              String(
                payload.remix_prompt ||
                  task.properties?.finalPrompt ||
                  job.compiled_prompt ||
                  finalPrompt,
              ),
            );
          } catch (error) {
            structuredLogger.warn("midjourney_auto_modal_failed", {
              jobId,
              taskId,
              message: client.redact(
                error instanceof Error ? error.message : String(error),
              ),
            });
          }
        }
        if (task.status === "SUCCESS") {
          if (
            typeof payload.remix_prompt === "string" &&
            !(await read()).modal_confirmed_at
          )
            throw new Error("远端动作已完成，但未请求改词，新提示词未应用。");
          if (!task.imageUrl) throw new Error("Midjourney 任务未返回图片。");
          const buttons = (task.buttons ?? []).map((b) =>
            mjButtonSchema.parse(b),
          );
          const result = mjResultSchema.parse({
            taskId,
            connectionId: connection.connectionId,
            speedMode: speed,
            action: task.action ?? String(payload.operation),
            resultKind:
              /UPSCALE/i.test(task.action ?? "") ||
              payload.result_kind === "single"
                ? "single"
                : "grid",
            finalPrompt: String(
              task.properties?.finalPrompt ??
                job.compiled_prompt ??
                finalPrompt,
            ),
            ...(task.promptEn ? { promptEn: task.promptEn } : {}),
            buttons,
            ...(payload.parent_mj_task_id
              ? {
                  parentTaskId: payload.parent_mj_task_id,
                  sourceButtonLabel: payload.source_button_label,
                }
              : {}),
          });
          output = { url: task.imageUrl, result };
          await save({
            vendor_output: output,
            generation_completed_at: new Date().toISOString(),
            result: { progress: "下载中", stage: "downloading" },
          });
          break;
        }
        await save({ result: { progress: task.progress ?? "等待中" } });
        await delay(3000, undefined, ctx.signal ? { signal: ctx.signal } : {});
      }
    }
    if (!output) throw new Error("Midjourney 等待超时，请核对远端任务。");
    const { url } = output;
    let buffer: Buffer;
    try {
      buffer = await retryTransientDownload(
        (attempt) =>
          (ctx.downloadRemoteAsset ?? downloadRemoteImageSafely)(url, {
            maxBytes: 32 * 1024 * 1024,
            headersTimeoutMs: 30_000,
            idleTimeoutMs: 45_000,
            totalTimeoutMs: 300_000,
            logContext: { jobId, jobType: "midjourney_generation", attempt },
            proxy: connection.proxy,
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }),
        ctx.signal,
        { logContext: { jobId, jobType: "midjourney_generation" } },
      );
    } catch (error) {
      ctx.signal?.throwIfAborted();
      const statusCode = Number((error as { statusCode?: number })?.statusCode);
      if ([401, 403, 404, 410].includes(statusCode)) {
        await save({ vendor_output: null });
        throw Object.assign(
          new Error("远端图片链接已失效，请核对远端任务或重新生成。"),
          {
            code: "asset_download_expired",
            statusCode,
            cause: error,
          },
        );
      }
      const descriptions = {
        download_blocked_address: "远端地址被安全策略拦截",
        download_headers_timeout: "等待响应头超时",
        download_idle_timeout: "下载流长时间无响应",
        download_total_timeout: "超过下载总时长上限",
        download_stream_reset: "远端连接提前断开",
        download_http_error: "远端服务返回错误",
        download_too_large: "图片超过下载大小限制",
      };
      const reason =
        error instanceof RemoteDownloadError
          ? descriptions[error.code]
          : "无法读取远端图片";
      throw Object.assign(
        new Error(
          `成图已生成但本地下载失败（${reason}）。可先检查该连接的出站代理设置，再点击「重新下载图片（不扣费）」。`,
        ),
        { code: "asset_download_failed", cause: error },
      );
    }
    const image = sharp(buffer, { limitInputPixels: 100_000_000 });
    const metadata = await image.metadata();
    await image.stats();
    const ext =
      metadata.format === "heif" && metadata.compression === "av1"
        ? "avif"
        : metadata.format;
    if (
      !metadata.width ||
      !metadata.height ||
      !ext ||
      !["png", "jpeg", "webp", "gif", "avif"].includes(ext)
    )
      throw new Error("Midjourney 返回了无效图片。");
    const objectPath = `${job.workspace_id}/generated/${jobId}.${ext}`;
    await writeGeneratedBuffer(ctx, objectPath, buffer);
    const { data: existing, error: lookupError } = await findGeneratedAsset(
      admin,
      objectPath,
    );
    if (lookupError) throw new Error("Midjourney 资产查询失败。");
    let assetId = existing?.id;
    if (!assetId) {
      const { data, error } = await admin
        .from("asset_objects")
        .insert({
          workspace_id: job.workspace_id,
          project_id: job.project_id,
          bucket: "project-assets",
          object_path: objectPath,
          mime_type: `image/${ext}`,
          byte_size: buffer.length,
          created_by: job.created_by,
        })
        .select("id")
        .single();
      assetId = data?.id;
      if (!assetId) {
        const { data: concurrent } = await findGeneratedAsset(
          admin,
          objectPath,
        );
        if (!concurrent?.id) {
          structuredLogger.error("midjourney_asset_save_failed", {
            jobId,
            message: error?.message,
          });
          throw new Error("Midjourney 资产记录保存失败。");
        }
        assetId = concurrent.id;
      }
    }
    await save({ download_completed_at: new Date().toISOString() });
    return {
      asset_id: assetId,
      width: metadata.width,
      height: metadata.height,
      mime_type: `image/${ext}`,
      mj_result: output.result,
    };
  } finally {
    clearInterval(heartbeat);
  }
};
registerExecutor("midjourney_generation", executeMidjourney);
