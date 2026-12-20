import "./features/jobs/executors/midjourney-generation.js";
import { pathToFileURL } from "node:url";
import { registerProviderAddonExecutors } from "./addons/registry.js";
import { closeSqlite } from "./database/sqlite-connection.js";
import { MediaPersistenceService } from "./features/uploads/media-persistence-service.js";

import { downloadRemoteImageSafely } from "./features/jobs/safe-image-download.js";
import {
  installOutboundProxyDispatcher,
  resolveConnectionFetch,
  setRuntimeGlobalOutboundProxy,
} from "./net/outbound-proxy.js";
installOutboundProxyDispatcher();

import { randomUUID } from "node:crypto";
import { loadServerEnv } from "./config/env.js";
import { createRuntimeProviderConfigStore } from "./config/runtime-provider-config.js";
import { readMp4Metadata } from "./features/jobs/executors/async-video.js";
import {
  type ExecutorContext,
  getExecutor,
  getExecutorRegistrations,
  getJobPolicy,
} from "./features/jobs/job-executor.js";
import {
  JobCanceledError,
  createJobService,
} from "./features/jobs/job-service.js";
import { createLocalClient } from "./local-client.js";
import { createLocalClientFactory } from "./local-client.js";
import {
  type FileQueueMessage,
  type QueueClaim,
  QueueLeaseLostError,
  createFileQueue,
  withQueueClaim,
} from "./queue/file-queue.js";
import { readLocalAsset, writeClaimedAsset } from "./storage/local-assets.js";
import { structuredLogger } from "./utils/structured-logger.js";

// Import executors to trigger registration via side effects
import "./features/jobs/executors/image-generation.js";
import "./features/jobs/executors/video-generation.js";

import type { BackgroundJobType } from "@zora/shared";

// Register all image/video providers via shared helper (keeps parity with app.ts)
import { registerAllProviders } from "./generation/providers/register-all.js";
import { clearProviders } from "./generation/providers/registry.js";

registerProviderAddonExecutors();

// 代码执行由 LocalShellBackend 的内置 execute 工具直接处理，不走 local queue。
const registrations = getExecutorRegistrations();
const QUEUES = [...new Set(registrations.map(({ policy }) => policy.queue))];
const QUEUE_TO_TYPE = Object.fromEntries(
  registrations.map(({ jobType, policy }) => [policy.queue, jobType]),
) as Record<string, BackgroundJobType>;
const VT_BY_QUEUE = Object.fromEntries(
  registrations.map(({ policy }) => [
    policy.queue,
    policy.visibilityTimeoutSeconds ?? 120,
  ]),
);

async function main() {
  const initialEnv = loadServerEnv();
  const providerSettingsStore = createRuntimeProviderConfigStore(
    initialEnv.dataRoot,
  );
  await providerSettingsStore.initialize(initialEnv.providerConnections);
  setRuntimeGlobalOutboundProxy(
    providerSettingsStore.getGlobalOutboundProxy(),
    initialEnv.port,
  );
  const env = loadServerEnv({
    // The master switch blocks new submissions; accepted jobs still finish.
    providerConnections: providerSettingsStore.getActiveConnections(true),
  });

  // Register all generation providers (shared with app.ts)
  registerAllProviders(env);

  const queueClient = createFileQueue(env.dataRoot);
  const createUserClient = createLocalClientFactory(env);

  let adminClient: ReturnType<typeof createLocalClient> | undefined;
  const getAdminClient = () => {
    adminClient ??= createLocalClient(env);
    return adminClient;
  };

  await new MediaPersistenceService(
    `http://localhost:${env.port}`,
  ).synchronizeAll(getAdminClient().database);

  const jobService = createJobService({
    createUserClient,
    getAdminClient,
  });
  const workerId = env.workerId ?? randomUUID().slice(0, 8);
  const tag = `[worker:${workerId}]`;
  structuredLogger.info("worker_auto_cleanup_disabled", {
    tag,
    reason:
      "User-driven cleanup: archive a project or explicitly run admin maintenance.",
  });

  // Base context — per-message fields (queue, msgId, renewVt) are added in processMessage
  const baseCtx = {
    jobService,
    queueClient,
    getAdminClient,
    env,
    connectionFetch: (
      connection: import("./config/env.js").ProviderConnection,
    ) => resolveConnectionFetch(connection.proxy),
    downloadRemoteAsset: downloadRemoteImageSafely,
    assetStorage: {
      read: (bucket: string, objectPath: string) =>
        readLocalAsset(env.localStorageRoot, bucket, objectPath),
      write: async (bucket: string, objectPath: string, buffer: Buffer) => {
        await writeClaimedAsset(
          getAdminClient().database,
          bucket,
          objectPath,
          buffer,
        );
      },
    },
    readMp4Metadata,
  };

  const CONCURRENCY_BY_QUEUE: Record<string, number> = {
    midjourney_generation_jobs: env.workerMidjourneyConcurrency ?? 3,
    image_generation_jobs: env.workerImageConcurrency ?? 3,
    video_generation_jobs: env.workerVideoConcurrency ?? 2,
  };

  const pollIntervalMs = Math.min(
    2_147_483_647,
    Math.max(1, env.workerPollIntervalMs ?? 500),
  );
  const stop = new AbortController();
  const onStop = () => stop.abort();
  process.on("SIGINT", onStop);
  process.on("SIGTERM", onStop);

  structuredLogger.info("worker_started", {
    tag,
    concurrency: QUEUES.map(
      (queue) => `${queue}=${CONCURRENCY_BY_QUEUE[queue] ?? 1}`,
    ).join(", "),
    pollIntervalMs,
  });

  try {
    await runWorkerLoop({
      signal: stop.signal,
      pollIntervalMs,
      concurrency: CONCURRENCY_BY_QUEUE,
      read: queueClient.read,
      prepareBatch: async () => {
        try {
          await providerSettingsStore.reload();
          setRuntimeGlobalOutboundProxy(
            providerSettingsStore.getGlobalOutboundProxy(),
            initialEnv.port,
          );
          env.providerConnections =
            providerSettingsStore.getActiveConnections(true);
          clearProviders();
          registerAllProviders(env);
        } catch (error) {
          structuredLogger.error("worker_provider_settings_reload_failed", {
            tag,
            error,
          });
        }
      },
      process: (queue, msg) => {
        const claim = claimFor(queue, msg);
        const controller = new AbortController();
        const jobId = msg.message.job_id;
        const checkCanceled = () => {
          if (typeof jobId !== "string") return;
          try {
            const row = getAdminClient()
              .database.sqlite.prepare(
                "SELECT status FROM background_jobs WHERE id=?",
              )
              .get(jobId) as { status: string } | undefined;
            if (row?.status === "canceled")
              controller.abort(new JobCanceledError("Job was canceled."));
          } catch (error) {
            structuredLogger.warn("worker_job_cancellation_check_failed", {
              tag,
              jobId,
              error,
            });
          }
        };
        const timer = setInterval(checkCanceled, 500);
        return withQueueClaim(env.dataRoot, claim, () =>
          processMessage(
            queue,
            msg,
            {
              ...baseCtx,
              queue,
              msgId: msg.msg_id,
              signal: controller.signal,
              beginSubmission: (provider, recoveryKey, canCancel) =>
                jobService.beginProviderSubmission(
                  String(jobId),
                  provider,
                  recoveryKey,
                  canCancel,
                ),
              renewVt: async (vtSeconds: number) => {
                try {
                  if (!(await queueClient.setVt(claim, vtSeconds))) {
                    controller.abort(
                      new QueueLeaseLostError(
                        "Worker no longer holds the queue lease.",
                      ),
                    );
                    structuredLogger.warn("worker_visibility_lease_lost", {
                      tag,
                      msgId: msg.msg_id,
                    });
                  }
                } catch (error) {
                  structuredLogger.warn(
                    "worker_visibility_timeout_renew_failed",
                    { tag, msgId: msg.msg_id, error },
                  );
                }
              },
            },
            tag,
          ),
        )
          .catch((error) => {
            if (!(error instanceof QueueLeaseLostError)) throw error;
            structuredLogger.warn("worker_visibility_lease_lost", {
              tag,
              msgId: msg.msg_id,
            });
          })
          .finally(() => clearInterval(timer));
      },
      tag,
    });
  } finally {
    process.off("SIGINT", onStop);
    process.off("SIGTERM", onStop);
    await queueClient.shutdown();
    closeSqlite(env.dataRoot);
    structuredLogger.info("worker_shutdown_complete", { tag });
  }
}

export async function runWorkerLoop({
  signal,
  pollIntervalMs,
  concurrency,
  read,
  prepareBatch,
  process,
  tag,
}: {
  signal: AbortSignal;
  pollIntervalMs: number;
  concurrency: Readonly<Record<string, number>>;
  read: (
    queue: string,
    visibilitySeconds: number,
    count: number,
  ) => Promise<FileQueueMessage[]>;
  prepareBatch: () => Promise<void>;
  process: (queue: string, message: FileQueueMessage) => Promise<void>;
  tag: string;
}) {
  const queues = QUEUES.map((name) => ({
    name,
    cap: concurrency[name] ?? 1,
    tasks: new Set<Promise<void>>(),
  }));
  let wake: (() => void) | undefined;
  let released = false;
  try {
    while (!signal.aborted) {
      let started = false;
      let readFailed = false;
      released = false;
      for (const { name, cap, tasks } of queues) {
        if (signal.aborted) break;
        const available = cap - tasks.size;
        if (available <= 0) continue;

        try {
          const messages = await read(
            name,
            VT_BY_QUEUE[name] ?? 120,
            available,
          );
          if (!messages.length || signal.aborted) continue;
          await prepareBatch();
          // A batch returned during shutdown can become visible when its lease expires.
          if (signal.aborted) break;
          for (const message of messages) {
            const task = process(name, message)
              .catch((error) =>
                structuredLogger.error("worker_job_processing_failed", {
                  tag,
                  jobId: message.message.job_id,
                  error,
                }),
              )
              .finally(() => {
                tasks.delete(task);
                released = true;
                wake?.();
              });
            tasks.add(task);
          }
          started = true;
        } catch (error) {
          readFailed = true;
          structuredLogger.error("worker_queue_poll_failed", {
            tag,
            queue: name,
            error,
          });
        }
      }
      if (signal.aborted) break;
      if (!readFailed && (started || released)) continue;

      const hasCapacity = queues.some(({ cap, tasks }) => tasks.size < cap);
      await new Promise<void>((resolve) => {
        const timer =
          hasCapacity || readFailed
            ? setTimeout(() => finish(), pollIntervalMs)
            : undefined;
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", finish);
          wake = undefined;
          resolve();
        };
        signal.addEventListener("abort", finish, { once: true });
        if (!readFailed) wake = finish;
      });
    }
  } finally {
    const tasks = queues.flatMap((queue) => [...queue.tasks]);
    structuredLogger.info("worker_shutdown_started", {
      tag,
      inFlight: tasks.length,
    });
    await Promise.allSettled(tasks);
  }
}

function claimFor(queue: string, msg: FileQueueMessage): QueueClaim {
  return { queue, messageId: msg.msg_id, version: msg.read_ct };
}

export async function processMessage(
  queue: string,
  msg: FileQueueMessage,
  ctx: ExecutorContext,
  tag: string,
) {
  const claim = claimFor(queue, msg);
  const jobId = msg.message.job_id as string;
  const jobType =
    (msg.message.job_type as BackgroundJobType) ?? QUEUE_TO_TYPE[queue];

  if (!jobId || !jobType) {
    structuredLogger.error("worker_invalid_message", {
      tag,
      queue,
      message: msg.message,
    });
    await ctx.queueClient.archive(claim);
    return;
  }

  const job = await ctx.jobService.getJobAdmin(jobId);
  const policy = getJobPolicy(jobType);
  if (
    ["canceled", "succeeded", "dead_letter"].includes(job.status) ||
    (policy?.failureMode === "fail" && job.status === "failed")
  ) {
    await ctx.queueClient.archive(claim);
    return;
  }

  // Extract traceability context from local queue message (if present)
  const sessionShort =
    typeof msg.message.session_id === "string"
      ? msg.message.session_id.slice(0, 8)
      : undefined;
  const startTime = Date.now();
  structuredLogger.info("worker_job_processing", {
    tag,
    jobId,
    jobType,
    sessionId: sessionShort,
  });

  const executor = getExecutor(jobType);
  if (!executor || !policy) {
    structuredLogger.error("worker_executor_missing", { tag, jobId, jobType });
    await ctx.jobService.settleClaimedJob(
      claim,
      jobId,
      {
        status: "failed",
        errorCode: "no_executor",
        errorMessage: `No executor registered for ${jobType}`,
      },
      true,
    );
    return;
  }

  const started = await ctx.jobService.claimJobForExecution(
    claim,
    jobId,
    policy.incrementAttempt,
  );
  if (!started) {
    await ctx.queueClient.archive(claim);
    return;
  }
  const attempts = policy.incrementAttempt ? started : undefined;
  const heartbeatSeconds = policy.heartbeatSeconds;
  const heartbeat = heartbeatSeconds
    ? setInterval(
        () =>
          void ctx.renewVt(
            policy.visibilityTimeoutSeconds ??
              Math.max(heartbeatSeconds * 4, 120),
          ),
        heartbeatSeconds * 1000,
      )
    : undefined;

  let jobCompleted = false;
  try {
    ctx.signal?.throwIfAborted();
    const result = await executor(
      jobId,
      msg.message as Record<string, unknown>,
      ctx,
    );
    const applied = await ctx.jobService.settleClaimedJob(
      claim,
      jobId,
      { status: "succeeded", result },
      true,
    );
    if (!applied) {
      await ctx.queueClient.archive(claim);
      jobCompleted = true;
      return;
    }
    jobCompleted = true;
    structuredLogger.info("worker_job_succeeded", {
      tag,
      jobId,
      elapsedMs: Date.now() - startTime,
    });
  } catch (err) {
    const reason =
      (err as { code?: string })?.code === "provider_recovery_unavailable"
        ? err
        : ctx.signal?.aborted
          ? ctx.signal.reason
          : err;
    if (
      reason instanceof JobCanceledError ||
      (reason as { code?: string })?.code === "job_canceled"
    ) {
      await ctx.queueClient.archive(claim);
      jobCompleted = true;
      return;
    }
    if (reason instanceof QueueLeaseLostError) {
      jobCompleted = true;
      throw reason;
    }
    const errorMessage = err instanceof Error ? err.message : String(err);
    const errorCode = (err as { code?: string })?.code ?? "executor_error";

    if (policy.retrySignal?.code === errorCode) {
      jobCompleted = true;
      await ctx.renewVt(
        (err as { delay?: number }).delay ??
          policy.retrySignal.defaultDelaySeconds,
      );
      return;
    }
    if (policy.failureMode === "fail") {
      await ctx.jobService.settleClaimedJob(
        claim,
        jobId,
        { status: "failed", errorCode, errorMessage },
        true,
      );
      jobCompleted = true;
      structuredLogger.error("worker_image_job_failed", {
        tag,
        jobId,
        errorCode,
        durationMs: Date.now() - startTime,
        error: errorMessage,
      });
      return;
    }

    // Non-retryable errors: retrying with the same input will always fail.
    // Dead-letter immediately so the caller (agent polling) gets fast feedback.
    const NON_RETRYABLE_CODES = new Set([
      "invalid_input",
      "model_not_found",
      "provider_not_found",
      "safety_filter",
      "provider_submit_failed",
      "provider_recovery_unavailable",
      "provider_generation_failed",
      "provider_result_missing",
    ]);
    const { attempt_count, max_attempts } =
      attempts ?? (await ctx.jobService.incrementAttempt(jobId));
    const shouldDeadLetter =
      attempt_count >= max_attempts || NON_RETRYABLE_CODES.has(errorCode);

    if (shouldDeadLetter) {
      await ctx.jobService.settleClaimedJob(
        claim,
        jobId,
        { status: "dead_letter", errorCode, errorMessage },
        true,
      );
      jobCompleted = true;

      structuredLogger.error("worker_job_dead_lettered", {
        tag,
        jobId,
        attempts: attempt_count,
        durationMs: Date.now() - startTime,
        error: errorMessage,
      });
    } else {
      await ctx.jobService.settleClaimedJob(
        claim,
        jobId,
        { status: "failed", errorCode, errorMessage },
        false,
      );
      jobCompleted = true;
      // Message will re-appear after VT expires for retry
      structuredLogger.warn("worker_job_retryable_failure", {
        tag,
        jobId,
        attempt: attempt_count,
        maxAttempts: max_attempts,
        durationMs: Date.now() - startTime,
        error: errorMessage,
      });
    }
  } finally {
    clearInterval(heartbeat);
    // shortcut: This status check does not protect against concurrent updates.
    if (!jobCompleted) {
      try {
        const current = await ctx.jobService.getJobAdmin(jobId);
        if (current.status === "running") {
          await ctx.jobService.settleClaimedJob(
            claim,
            jobId,
            {
              status: "failed",
              errorCode: "worker_crash",
              errorMessage:
                "Job was left in running state due to worker failure",
            },
            false,
          );
          structuredLogger.error("worker_job_orphaned_running_state", {
            tag,
            jobId,
            durationMs: Date.now() - startTime,
          });
        }
      } catch (cleanupErr) {
        structuredLogger.error("worker_job_cleanup_failed", {
          tag,
          jobId,
          error: cleanupErr,
        });
      }
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((err) => {
    structuredLogger.error("worker_fatal_error", { error: err });
    process.exit(1);
  });
}
