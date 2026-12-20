import type { JobPolicy } from "@zora/addon-sdk";
import { imageGenerationFailureMode } from "@zora/shared";
import type { BackgroundJobType } from "@zora/shared";

import type { ServerEnv } from "../../config/env.js";
import type { LocalClient } from "../../database/admin.js";
import type { FileQueue } from "../../queue/file-queue.js";
import type { JobService } from "./job-service.js";

export type ExecutorContext = {
  jobService: JobService;
  queueClient: FileQueue;
  getAdminClient: () => LocalClient;
  env: ServerEnv;
  /** Local queue name for the current job (set per-message by the worker). */
  queue: string;
  /** Local queue message id for the current job (set per-message by the worker). */
  msgId: number;
  signal?: AbortSignal;
  connectionFetch?: (
    connection: import("../../config/env.js").ProviderConnection,
  ) => typeof fetch;
  downloadRemoteAsset?: (
    url: string,
    options: import("./safe-image-download.js").SafeImageDownloadOptions,
  ) => Promise<Buffer>;
  openRemoteAsset?: (
    url: string,
    options: Omit<
      import("./safe-image-download.js").SafeImageDownloadOptions,
      "maxBytes" | "contentType"
    >,
  ) => Promise<Response>;
  beginSubmission?: (
    provider: string,
    recoveryKey?: string,
    canCancel?: boolean,
  ) => Promise<void>;
  /**
   * Best-effort VT renewal — extends visibility timeout so the message
   * stays invisible while the executor is still working.
   * Never throws; logs on failure.
   */
  renewVt: (vtSeconds: number) => Promise<void>;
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

export type JobExecutor = (
  jobId: string,
  payload: Record<string, unknown>,
  ctx: ExecutorContext,
) => Promise<Record<string, unknown>>;

export type JobExecutorRegistration = {
  executor?: JobExecutor;
  policy: JobPolicy;
};

const defaultPolicies: Partial<Record<BackgroundJobType, JobPolicy>> = {
  midjourney_generation: {
    queue: "midjourney_generation_jobs",
    incrementAttempt: true,
    visibilityTimeoutSeconds: 180,
    cancel: "immediate",
    failureMode: "fail",
  },
  image_generation: {
    queue: "image_generation_jobs",
    incrementAttempt: true,
    visibilityTimeoutSeconds: 120,
    cancel: "provider-remote-ack",
    failureMode: imageGenerationFailureMode,
  },
  video_generation: {
    queue: "video_generation_jobs",
    incrementAttempt: true,
    visibilityTimeoutSeconds: 300,
    cancel: "provider-remote-ack",
    failureMode: "retry",
  },
};
const executors = new Map<BackgroundJobType, JobExecutorRegistration>(
  Object.entries(defaultPolicies).map(([jobType, policy]) => [
    jobType as BackgroundJobType,
    { policy },
  ]),
);

export function registerExecutor(
  jobType: BackgroundJobType,
  executor: JobExecutor,
  policy = defaultPolicies[jobType],
): void {
  if (!policy) throw new Error(`Missing JobPolicy for ${jobType}`);
  executors.set(jobType, { executor, policy });
}

export function getExecutor(
  jobType: BackgroundJobType,
): JobExecutor | undefined {
  return executors.get(jobType)?.executor;
}

export function getExecutorRegistration(
  jobType: BackgroundJobType,
): JobExecutorRegistration | undefined {
  return executors.get(jobType);
}

export function getJobPolicy(jobType: BackgroundJobType) {
  return executors.get(jobType)?.policy;
}

export function getExecutorRegistrations() {
  return [...executors.entries()].map(([jobType, registration]) => ({
    jobType,
    ...registration,
  }));
}
