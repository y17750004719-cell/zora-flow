import { randomUUID } from "node:crypto";
import {
  inspectSource,
  overrides,
  runningHubClient,
} from "@zora/addon-runninghub/client";
import {
  type Definition,
  type Values,
  isSingleImageAction,
  sourceLabel,
} from "@zora/addon-runninghub/workflow";
import type {
  AddonConnection,
  ImageActionKind,
  ImageExpandPadding,
} from "@zora/addon-sdk";
import {
  ImageExpandInputError,
  buildExpandAssets,
} from "@zora/addon-sdk/image-expand";
import type Database from "better-sqlite3";
import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";
export type RunningHubExecutorContext = {
  getAdminClient(): {
    database: {
      sqlite: Database.Database;
      withWriteLock<T>(operation: () => T | Promise<T>): Promise<T>;
    };
  };
  env: { providerConnections: AddonConnection[] };
  signal?: AbortSignal;
  connectionFetch?: (connection: AddonConnection) => typeof fetch;
  downloadRemoteAsset?: (
    url: string,
    options: {
      maxBytes: number;
      timeoutMs: number;
      signal?: AbortSignal;
      proxy?: AddonConnection["proxy"] | undefined;
    },
  ) => Promise<Buffer>;
  renewVt(vtSeconds: number): Promise<void>;
  assetStorage?: {
    read(bucket: string, objectPath: string): Promise<Buffer>;
    write(
      bucket: string,
      objectPath: string,
      buffer: Buffer,
      upsert?: boolean,
    ): Promise<void>;
  };
  readMp4Metadata?: (buffer: Buffer) => {
    width?: number;
    height?: number;
    durationSeconds?: number;
  };
};
type Item = {
  id: string;
  url: string;
  outputType: string;
  asset_id?: string;
  width?: number;
  height?: number;
  mime_type?: string;
  duration_seconds?: number;
  unsupported?: boolean;
};
type Row = {
  workspace_id: string;
  project_id: string;
  created_by: string;
  status: string;
  payload: {
    definition: Definition;
    inputs: Values;
    image_action?: {
      kind: ImageActionKind;
      expand?: ImageExpandPadding;
      imageSlot?: string;
      maskSlot?: string;
      imageAssetId: string;
      maskAssetId?: string;
      maskFormat?: "transparent-brush" | "white-brush";
    };
  };
  generation_started_at?: string;
  vendor_prediction_id?: string;
  vendor_output?: Item[];
  cancel_requested?: boolean;
  cancel_sent?: boolean;
  cancel_rejected?: boolean;
};
const cancelRejected = "RunningHub 未接受取消请求，任务仍会继续查询。";
const formats: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
};
function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}
function pending(message: string, delay = 5): never {
  throw Object.assign(new Error(message), { code: "workflow_pending", delay });
}
const reference = (url: string) => {
  const u = new URL(url);
  return u.origin + u.pathname;
};
async function download(
  url: string,
  ctx: RunningHubExecutorContext,
  connection: AddonConnection,
) {
  const u = new URL(url);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    (u.port && !(u.hostname === "hbxy.runninghub.cn" && u.port === "11143")) ||
    (u.hostname !== "rh-comfyui01.tos-cn-beijing.volces.com" &&
      !/(^|\.)(runninghub\.(cn|ai)|myqcloud\.com|aliyuncs\.com|runninghub\.com|rh-images\.xiaoyaoyou\.com)$/i.test(
        u.hostname,
      ))
  )
    throw new Error("返回了尚不支持的素材域名。");
  const cap = 256 * 1024 * 1024;
  if (ctx.downloadRemoteAsset)
    return ctx.downloadRemoteAsset(u.href, {
      maxBytes: cap,
      timeoutMs: 90_000,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      proxy: connection.proxy,
    });
  const res = await fetch(u, {
    redirect: "error",
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok || !res.body) throw new Error(`结果下载失败 (${res.status})`);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > cap) throw new Error("结果文件超过 256 MB。");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}
export async function executeWorkflow(
  jobId: string,
  _message: Record<string, unknown>,
  ctx: RunningHubExecutorContext,
) {
  const admin = ctx.getAdminClient();
  const db = admin.database.sqlite;
  const read = (): Row =>
    JSON.parse(
      (
        db
          .prepare("SELECT data FROM background_jobs WHERE id=?")
          .get(jobId) as { data: string }
      ).data,
    );
  const patchLocked = (fields: Record<string, unknown>) =>
    db
      .prepare("UPDATE background_jobs SET data=json_patch(data,?) WHERE id=?")
      .run(JSON.stringify(fields), jobId);
  const lock = <T>(op: () => T) => admin.database.withWriteLock(op);
  const patch = (fields: Record<string, unknown>) =>
    lock(() => patchLocked(fields));
  const checkpoint = (item: Item) => {
    const items = read().vendor_output;
    if (!items) throw new Error("缺少结果清单。");
    const index = items.findIndex((x) => x.id === item.id);
    if (index < 0) throw new Error("结果清单已更改。");
    if (!items[index]?.asset_id) items[index] = item;
    patchLocked({
      vendor_output: items,
      result: {
        outputs: items
          .filter((x) => x.asset_id || x.unsupported)
          .map(publicItem),
      },
    });
  };
  const row = read();
  if (row.status === "canceled") return {};
  const { definition, inputs, image_action: action } = row.payload;
  if (!ctx.assetStorage || !ctx.readMp4Metadata)
    fail("executor_context_unavailable", "宿主未提供素材存储服务。");
  const connection = ctx.env.providerConnections.find(
    (c) =>
      c.providerId === "runninghub" &&
      c.connectionId === (definition.connectionId ?? "runninghub"),
  );
  const key = connection?.apiKey;
  if (!connection || !key)
    fail("provider_not_found", "请检查 RunningHub 凭证。");
  const transport = ctx.connectionFetch?.(connection);
  const api = runningHubClient(key, transport, undefined, ctx.signal);
  let taskId = row.vendor_prediction_id;
  if (!taskId) {
    if (row.generation_started_at) {
      if (Date.now() - Date.parse(row.generation_started_at) < 90000)
        pending("正在等待提交回执。");
      fail(
        "provider_recovery_unavailable",
        `提交结果待核对，请先在 RunningHub 查看任务记录。本地任务 ${jobId}`,
      );
    }
    const storage = ctx.assetStorage;
    const readImage = async (id: string) => {
      const asset = db
        .prepare(
          "SELECT data FROM asset_objects WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
        )
        .get(id, row.workspace_id) as { data: string } | undefined;
      if (!asset) fail("invalid_input", "输入素材已不可用。");
      const a = JSON.parse(asset.data);
      if (!String(a.mime_type).startsWith("image/"))
        fail("invalid_input", "需要图片素材。");
      const buffer = await storage.read(a.bucket, a.object_path);
      if (!buffer) fail("invalid_input", "输入素材已不可用。");
      return { buffer, mime: String(a.mime_type) };
    };
    const verified = new Map<string, Awaited<ReturnType<typeof readImage>>>();
    const prepared = new Map<string, Awaited<ReturnType<typeof readImage>>>();
    if (action?.kind === "expand") {
      if (!action.expand || !action.imageSlot || !action.maskSlot)
        fail("invalid_input", "缺少扩图参数或素材字段。");
      try {
        const original = await readImage(action.imageAssetId);
        const { clean, alpha, width, height } = await buildExpandAssets(
          original.buffer,
          action.expand,
        );
        const mask = await sharp(alpha, { raw: { width, height, channels: 1 } })
          .toColourspace("srgb")
          .ensureAlpha()
          .png()
          .toBuffer();
        prepared.set(action.imageSlot, { buffer: clean, mime: "image/png" });
        prepared.set(action.maskSlot, { buffer: mask, mime: "image/png" });
      } catch (error) {
        if (error instanceof ImageExpandInputError) throw error;
        throw new ImageExpandInputError();
      }
    } else if (action && !isSingleImageAction(action.kind)) {
      if (!action.maskAssetId) fail("invalid_input", "缺少蒙版素材。");
      const original = await readImage(action.imageAssetId);
      const mask = await readImage(action.maskAssetId);
      const [imageMeta, maskMeta] = await Promise.all([
        sharp(original.buffer).metadata(),
        sharp(mask.buffer).metadata(),
      ]).catch(() => fail("invalid_input", "原图或蒙版无法解码。"));
      const oriented = imageMeta.autoOrient ?? imageMeta;
      if (
        maskMeta.format !== "png" ||
        !oriented.width ||
        !oriented.height ||
        oriented.width !== maskMeta.width ||
        oriented.height !== maskMeta.height
      )
        fail("invalid_input", "蒙版必须是与原图尺寸一致的 PNG。");
      if (action.kind === "repaint" || action.maskFormat) {
        const limitInputPixels = 24_000_000;
        if (oriented.width * oriented.height > limitInputPixels)
          fail("invalid_input", "蒙版像素尺寸过大。");
        const { data, info } = await sharp(mask.buffer, { limitInputPixels })
          .toColourspace("srgb")
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true })
          .catch(() => fail("invalid_input", "蒙版无法解码。"));
        let hasSelection = false;
        for (let i = 0; i < data.length; i += info.channels) {
          const value = data[i];
          const alpha = data[i + 3] ?? 255;
          if (action.kind === "erase") {
            hasSelection =
              action.maskFormat === "transparent-brush"
                ? alpha < 255
                : alpha > 0 && !!(value || data[i + 1] || data[i + 2]);
            if (hasSelection) break;
            continue;
          }
          if (
            (value !== 0 && value !== 255) ||
            data[i + 1] !== value ||
            data[i + 2] !== value ||
            alpha !== 255
          )
            fail(
              "invalid_input",
              "重绘蒙版必须是白色选区、黑色背景的不透明黑白 PNG。",
            );
          hasSelection ||= value === 255;
        }
        if (!hasSelection) fail("invalid_input", "蒙版没有有效选区。");
      }
      verified.set(action.imageAssetId, original);
      verified.set(action.maskAssetId, mask);
    }
    const graph = await inspectSource(api, definition);
    if (
      graph.signature !== definition.signature ||
      graph.unsupportedFields?.length
    )
      fail(
        "invalid_input",
        `远端${sourceLabel(definition.sourceType)}已更新，请重新导入并核对字段。`,
      );
    const fields = await overrides(
      definition.fields,
      inputs,
      async (id, slot) => {
        const { buffer, mime } =
          prepared.get(slot) ?? verified.get(id) ?? (await readImage(id));
        return api.upload(
          new Blob([new Uint8Array(buffer)], { type: mime }),
          `image.${mime.split("/")[1]}`,
        );
      },
      new Set(prepared.keys()),
    );
    if (
      (action?.kind === "repaint" || action?.kind === "expand") &&
      definition.sourceType !== "app"
    ) {
      const maskField = definition.fields.find(
        (field) =>
          field.classType === "LoadImageMask" &&
          field.fieldName === "image" &&
          (action.kind === "expand"
            ? field.slotId === action.maskSlot
            : inputs[field.slotId] === action.maskAssetId),
      );
      const channel = graph.fields.find(
        (field) =>
          field.nodeId === maskField?.nodeId && field.fieldName === "channel",
      );
      if (channel) {
        const existing = fields.find(
          (field) =>
            field.nodeId === channel.nodeId && field.fieldName === "channel",
        );
        if (existing) existing.fieldValue = "red";
        else
          fields.push({
            nodeId: channel.nodeId,
            fieldName: "channel",
            fieldValue: "red",
          });
      }
    }
    const claimed = await lock(() =>
      db
        .prepare(
          "UPDATE background_jobs SET data=json_set(data,'$.generation_started_at',?,'$.vendor_name','runninghub') WHERE id=? AND status='running' AND json_extract(data,'$.generation_started_at') IS NULL AND coalesce(json_extract(data,'$.cancel_requested'),0)=0",
        )
        .run(new Date().toISOString(), jobId),
    );
    if (!claimed.changes) pending("正在确认任务状态。");
    let initialStatus: string | undefined;
    try {
      const created =
        definition.sourceType === "app"
          ? await api.createApp(definition.webappId, fields)
          : await api.create(definition.workflowId, fields);
      taskId = created.taskId;
      initialStatus = created.taskStatus;
    } catch (e) {
      if (e instanceof Error && "rejected" in e)
        fail("provider_submit_failed", String((e as Error).message));
      fail(
        "provider_recovery_unavailable",
        `提交结果待核对，请先在 RunningHub 查看任务记录。本地任务 ${jobId}`,
      );
    }
    await patch({
      vendor_prediction_id: taskId,
      vendor_initial_status: initialStatus,
    });
  }
  let items = row.vendor_output;
  if (!items) {
    const current = read();
    let rejected = current.cancel_rejected;
    let cancelSent = current.cancel_sent;
    if (current.cancel_requested && !cancelSent && !rejected) {
      try {
        await runningHubClient(key, transport).cancel(taskId);
        await patch({ cancel_sent: true });
        cancelSent = true;
      } catch (error) {
        if (
          definition.sourceType === "app" &&
          error instanceof Error &&
          "rejected" in error
        ) {
          rejected = true;
          await patch({
            cancel_rejected: true,
            remote_cancel_status: "rejected",
            error_message: cancelRejected,
          });
        }
      }
    }
    let remote: Awaited<ReturnType<typeof api.query>>;
    try {
      remote = await api.query(taskId);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (
        e instanceof TypeError ||
        (e instanceof Error &&
          ["TimeoutError", "AbortError"].includes(e.name)) ||
        status === 429 ||
        (status && status >= 500)
      ) {
        const retry = Number((e as { retryAfter?: string }).retryAfter);
        pending("查询暂时不可用。", Math.max(5, Math.min(600, retry || 10)));
      }
      throw e;
    }
    // Confirmed app cancellations can remove the task from RunningHub's query index.
    if (
      ["CANCELLED", "CANCELED"].includes(remote.status) ||
      (definition.sourceType === "app" &&
        cancelSent &&
        remote.status === "" &&
        String(remote.errorCode) === "1004")
    ) {
      await patch({
        status: "canceled",
        remote_cancel_status: "confirmed",
        error_message: "远端已确认取消。",
        canceled_at: new Date().toISOString(),
      });
      return {};
    }
    if (remote.status === "FAILED")
      fail(
        "provider_generation_failed",
        `RunningHub 任务失败 (${remote.errorCode ?? "FAILED"})${current.cancel_requested ? "；此前已请求取消，远端未单独确认取消。" : ""}`,
      );
    if (
      ![
        "SUCCESS",
        "QUEUED",
        "RUNNING",
        "PENDING",
        "CREATE",
        "WAITING",
      ].includes(remote.status)
    )
      throw new Error("RunningHub 返回了无法识别的任务状态。");
    if (remote.status !== "SUCCESS")
      pending(
        rejected
          ? cancelRejected
          : current.cancel_requested
            ? "已请求取消，等待远端确认。"
            : "等待 RunningHub 生成。",
      );
    if (current.cancel_requested && !rejected)
      await patch({ remote_cancel_status: "rejected", cancel_rejected: true });
    if (!remote.results?.length)
      fail("provider_result_missing", "RunningHub 没有返回结果。");
    const firstImage =
      action &&
      remote.results.find((item) =>
        formats[item.outputType.toLowerCase()]?.startsWith("image/"),
      );
    if (action && !firstImage)
      fail("provider_result_missing", "图片工具没有返回图片。");
    const results = firstImage ? [firstImage] : remote.results;
    items = await lock(() => {
      const existing = read().vendor_output;
      if (existing) return existing;
      const manifest = results.map((x) => ({ ...x, id: randomUUID() }));
      patchLocked({
        vendor_output: manifest,
        generation_completed_at: new Date().toISOString(),
      });
      return manifest;
    });
  }
  for (const item of items) {
    if (item.asset_id || item.unsupported) continue;
    const mime = formats[item.outputType.toLowerCase()];
    if (!mime) {
      item.unsupported = true;
      await lock(() => checkpoint(item));
      continue;
    }
    await ctx.renewVt(180);
    let bytes: Buffer;
    try {
      bytes = await download(item.url, ctx, connection);
    } catch (e) {
      const fresh = await api.query(taskId);
      const matches = fresh.results?.filter(
        (x) =>
          x.outputType === item.outputType &&
          reference(x.url) === reference(item.url),
      );
      const renewed = matches?.length === 1 ? matches[0] : undefined;
      if (!renewed || renewed.url === item.url) throw e;
      item.url = renewed.url;
      await lock(() => checkpoint(item));
      bytes = await download(item.url, ctx, connection);
    }
    if ((await fileTypeFromBuffer(bytes))?.mime !== mime) {
      if (action)
        fail("provider_result_missing", "结果文件内容与远端返回的格式不一致。");
      throw new Error("结果文件内容与远端返回的格式不一致。");
    }
    const video = mime === "video/mp4" ? ctx.readMp4Metadata(bytes) : undefined;
    const metadata = video ? undefined : await sharp(bytes).metadata();
    if (
      action?.kind === "cutout" &&
      (mime !== "image/png" || !metadata?.hasAlpha)
    )
      fail("provider_result_missing", "抠图结果必须是带 Alpha 通道的 PNG。");
    const { width, height } = video ?? metadata ?? {};
    if (!width || !height) {
      if (action)
        fail("provider_result_missing", "结果文件缺少有效的媒体尺寸。");
      throw new Error("结果文件缺少有效的媒体尺寸。");
    }
    const path = `${row.workspace_id}/generated/${jobId}/${item.id}.${item.outputType.toLowerCase()}`;
    await ctx.assetStorage.write("project-assets", path, bytes, true);
    await lock(() =>
      db
        .transaction(() => {
          const data = {
            id: item.id,
            workspace_id: row.workspace_id,
            project_id: row.project_id,
            created_by: row.created_by,
            bucket: "project-assets",
            object_path: path,
            mime_type: mime,
            byte_size: bytes.length,
            created_at: new Date().toISOString(),
          };
          db.prepare(
            "INSERT OR IGNORE INTO asset_objects(_key,data) VALUES (?,?)",
          ).run(item.id, JSON.stringify(data));
          Object.assign(item, {
            asset_id: item.id,
            width,
            height,
            ...(video?.durationSeconds
              ? { duration_seconds: video.durationSeconds }
              : {}),
            mime_type: mime,
          });
          checkpoint(item);
        })
        .immediate(),
    );
  }
  await patch({ download_completed_at: new Date().toISOString() });
  return {
    outputs: items.map(publicItem),
    ...(read().cancel_rejected
      ? { notice: "RunningHub 未接受取消请求，任务已完成。" }
      : {}),
  };
}
function publicItem({ url: _, ...rest }: Item) {
  return rest;
}
