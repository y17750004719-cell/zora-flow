import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  PHOTOCRAFT_FILL_MAX_PIXELS,
  type PhotoCraftFillRequest,
  type StoredPhotoCraftFill,
  isPhotoCraftFillModelSupported,
  photoCraftMaxReferenceImages,
  storedPhotoCraftFillSchema,
} from "@zora/shared";
import sharp from "sharp";
import { z } from "zod";
import type { ServerEnv } from "../../config/env.js";
import type { AuthenticatedUser } from "../../database/user.js";
import {
  getAvailableImageModels,
  getImageProvider,
} from "../../generation/providers/registry.js";
import type { ViewerService } from "../bootstrap/ensure-user-foundation.js";
import type { JobService } from "../jobs/job-service.js";
import { validatePhotoCraftFillPng } from "./photocraft-fill-image.js";

const fileLifetimeMs = 60 * 60_000;
export class PhotoCraftFillError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function resolvePhotoCraftFillModel(
  env: ServerEnv,
  options: PhotoCraftFillRequest,
  referenceCount: number,
) {
  const { binding, quality, resolution } = options;
  const model = `${binding.connectionId}:${binding.modelId}`;
  const entry = getAvailableImageModels(true).find(
    (item) =>
      item.id === model &&
      item.provider === binding.connectionId &&
      item.model === binding.modelId &&
      env.providerConnections.some(
        (connection) =>
          connection.enabled &&
          connection.apiKey &&
          connection.providerId === item.providerId &&
          connection.connectionId === item.connectionId &&
          connection.protocol === item.protocol &&
          connection.models.includes(binding.modelId),
      ),
  );
  const caps = entry?.imageCapabilities;
  if (!entry || !caps || !isPhotoCraftFillModelSupported(caps))
    throw new PhotoCraftFillError(
      400,
      "unsupported_option",
      "所选连接或模型不支持 PhotoCraft 选区填充。",
    );
  if (
    referenceCount > photoCraftMaxReferenceImages(caps) ||
    (quality !== undefined && !caps.qualities.includes(quality)) ||
    (resolution !== undefined && !caps.resolutions.includes(resolution))
  )
    throw new PhotoCraftFillError(
      400,
      "unsupported_option",
      "所选模型不支持当前参考图数量、分辨率或质量。",
    );
  return { model, caps, provider: getImageProvider(entry.provider) };
}

type FillFiles = { image: Buffer; mask: Buffer; references: Buffer[] };
const fillRoot = (env: ServerEnv) => join(env.dataRoot, "photocraft-fill");
const inputPath = (env: ServerEnv, key: string) =>
  join(fillRoot(env), `input-${key}`);
const resultPath = (env: ServerEnv, id: string) =>
  join(fillRoot(env), `result-${id}.png`);

function errorCode(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code;
}

export async function readPhotoCraftFillInputs(
  env: ServerEnv,
  fill: StoredPhotoCraftFill,
): Promise<FillFiles> {
  const dir = inputPath(env, fill.inputKey);
  const [image, mask, ...references] = await Promise.all([
    readFile(join(dir, "image.png")),
    readFile(join(dir, "mask.png")),
    ...Array.from({ length: fill.referenceCount }, (_, index) =>
      readFile(join(dir, `reference-${index}`)),
    ),
  ]);
  return { image, mask, references };
}

export function removePhotoCraftFillInputs(env: ServerEnv, key: string) {
  return rm(inputPath(env, key), { recursive: true, force: true });
}

export async function writePhotoCraftFillResult(
  env: ServerEnv,
  jobId: string,
  png: Buffer,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  await mkdir(fillRoot(env), { recursive: true, mode: 0o700 });
  const temporary = join(fillRoot(env), `staging-${randomUUID()}`);
  try {
    await writeFile(temporary, png, {
      mode: 0o600,
      ...(signal ? { signal } : {}),
    });
    signal?.throwIfAborted();
    await rename(temporary, resultPath(env, jobId));
  } finally {
    await rm(temporary, { force: true });
  }
}

export function createPhotoCraftFillService(options: {
  env: ServerEnv;
  jobs: Pick<JobService, "createJob" | "getJob">;
  viewer: Pick<ViewerService, "ensureViewer">;
}) {
  const { env, jobs, viewer } = options;
  const root = fillRoot(env);
  return {
    async cleanup() {
      let entries: string[];
      try {
        entries = await readdir(root);
      } catch (error) {
        if (errorCode(error) === "ENOENT") return;
        throw error;
      }
      const cutoff = Date.now() - fileLifetimeMs;
      await Promise.all(
        entries.map(async (entry) => {
          if (!/^(?:input-|result-|staging-)/.test(entry)) return;
          const path = join(root, entry);
          try {
            if ((await stat(path)).mtimeMs < cutoff)
              await rm(path, { recursive: true, force: true });
          } catch (error) {
            if (errorCode(error) !== "ENOENT") throw error;
          }
        }),
      );
    },

    async submitFill(
      user: AuthenticatedUser,
      input: PhotoCraftFillRequest,
      files: FillFiles,
    ) {
      const { model } = resolvePhotoCraftFillModel(
        env,
        input,
        files.references.length,
      );
      try {
        await Promise.all([
          validatePhotoCraftFillPng(files.image, input.snapshot.crop),
          validatePhotoCraftFillPng(files.mask, input.snapshot.crop),
          ...files.references.map(async (bytes) => {
            const { format, pages } = await sharp(bytes, {
              limitInputPixels: PHOTOCRAFT_FILL_MAX_PIXELS,
            }).metadata();
            if (
              !["png", "jpeg", "webp"].includes(format ?? "") ||
              (pages ?? 1) !== 1
            )
              throw new Error("参考图须为静态 PNG、JPEG 或 WebP。");
          }),
        ]);
      } catch (error) {
        throw new PhotoCraftFillError(
          400,
          "invalid_photocraft_fill",
          error instanceof Error ? error.message : "填充图片无效。",
        );
      }

      const { workspace } = await viewer.ensureViewer(user);
      const hash = createHash("sha256").update(
        JSON.stringify([user.id, workspace.id, input]),
      );
      for (const bytes of [files.image, files.mask, ...files.references])
        hash.update(createHash("sha256").update(bytes).digest());
      const inputKey = hash.digest("hex");
      const dir = inputPath(env, inputKey);
      const temporary = join(root, `staging-${randomUUID()}`);
      await mkdir(temporary, { recursive: true, mode: 0o700 });
      try {
        await Promise.allSettled([
          writeFile(join(temporary, "image.png"), files.image, { mode: 0o600 }),
          writeFile(join(temporary, "mask.png"), files.mask, { mode: 0o600 }),
          ...files.references.map((bytes, index) =>
            writeFile(join(temporary, `reference-${index}`), bytes, {
              mode: 0o600,
            }),
          ),
        ]).then((results) => {
          for (const result of results)
            if (result.status === "rejected") throw result.reason;
        });
        try {
          await rename(temporary, dir);
        } catch (error) {
          if (!["EEXIST", "ENOTEMPTY"].includes(errorCode(error) ?? ""))
            throw error;
        }
        const fill = {
          ...input,
          inputKey,
          referenceCount: files.references.length,
        };
        let job: Awaited<ReturnType<JobService["createJob"]>>;
        try {
          job = await jobs.createJob(user, {
            workspaceId: workspace.id,
            ...(input.projectId ? { projectId: input.projectId } : {}),
            jobType: "image_generation",
            strictIdempotency: true,
            idempotencyKey: `photocraft-fill:${input.requestId}`,
            payload: { model, photocraft_fill: fill },
          });
        } catch (error) {
          // On a storage error the enqueue may already have succeeded. The expiry sweep owns cleanup.
          if ((error as { statusCode?: number })?.statusCode === 409)
            await removePhotoCraftFillInputs(env, inputKey);
          throw error;
        }
        if (job.status !== "queued" && job.status !== "running")
          await removePhotoCraftFillInputs(env, inputKey);
        return { jobId: job.id };
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },

    async readFillResult(user: AuthenticatedUser, jobId: string) {
      const id = z.string().uuid().parse(jobId);
      const job = await jobs.getJob(user, id);
      const fill = storedPhotoCraftFillSchema.safeParse(
        job.payload.photocraft_fill,
      );
      if (
        job.created_by !== user.id ||
        job.job_type !== "image_generation" ||
        job.canvas_id !== null ||
        !fill.success
      )
        throw new PhotoCraftFillError(
          404,
          "job_not_found",
          "找不到此 PhotoCraft 填充任务。",
        );
      if (job.status !== "succeeded")
        throw new PhotoCraftFillError(
          409,
          "fill_result_unavailable",
          job.error_message || "PhotoCraft 填充结果尚未就绪。",
        );
      try {
        return {
          png: await readFile(resultPath(env, id)),
          crop: fill.data.snapshot.crop,
        };
      } catch (error) {
        if (errorCode(error) === "ENOENT")
          throw new PhotoCraftFillError(
            410,
            "fill_result_expired",
            "PhotoCraft 填充结果已过期。",
          );
        throw error;
      }
    },
  };
}

export type PhotoCraftFillService = ReturnType<
  typeof createPhotoCraftFillService
>;
