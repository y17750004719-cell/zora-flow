import type {
  BackgroundJob,
  BackgroundJobStatus,
  BackgroundJobType,
  Json,
} from "@zora/shared";
import { tableRows } from "../../database/file-store.js";
import { enqueue } from "../../database/operations.js";
import { type QueueClaim, withQueueClaim } from "../../queue/file-queue.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import { getExecutorRegistration } from "./job-executor.js";

import type { AuthenticatedUser, LocalClient } from "../../database/user.js";

export class JobServiceError extends Error {
  readonly statusCode: number;
  readonly code:
    | "no_visible_layers"
    | "job_not_found"
    | "job_create_failed"
    | "job_query_failed"
    | "job_cancel_failed"
    | "job_retry_download_failed";

  constructor(
    code: JobServiceError["code"],
    message: string,
    statusCode: number,
  ) {
    super(message);
    this.name = "JobServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export type CreateJobInput = {
  idempotencyKey?: string;
  strictIdempotency?: boolean;
  workspaceId: string;
  projectId?: string;
  canvasId?: string;
  sessionId?: string;
  threadId?: string;
  jobType: BackgroundJobType;
  payload: Record<string, unknown>;
};

export class JobCanceledError extends Error {
  readonly code = "job_canceled";
}

type QueueJobOutcome =
  | { status: "succeeded"; result: Record<string, unknown> }
  | {
      status: "failed" | "dead_letter";
      errorCode: string;
      errorMessage: string;
    };

export type JobService = {
  createJob(
    user: AuthenticatedUser,
    input: CreateJobInput,
  ): Promise<BackgroundJob>;
  getJob(user: AuthenticatedUser, jobId: string): Promise<BackgroundJob>;
  listJobs(
    user: AuthenticatedUser,
    filters?: { status?: BackgroundJobStatus; jobType?: BackgroundJobType },
  ): Promise<BackgroundJob[]>;
  cancelJob(user: AuthenticatedUser, jobId: string): Promise<BackgroundJob>;
  retrySavedOutputDownload(
    user: AuthenticatedUser,
    jobId: string,
    scope: {
      workspaceId: string;
      canvasId: string;
      nodeId: string;
      jobType: BackgroundJobType;
      validateJob?: (job: Record<string, unknown>) => void;
    },
  ): Promise<BackgroundJob>;
  getJobAdmin(jobId: string): Promise<BackgroundJob>;

  claimJobForExecution(
    claim: QueueClaim,
    jobId: string,
    increment: boolean,
  ): Promise<{ attempt_count: number; max_attempts: number } | null>;
  beginProviderSubmission(
    jobId: string,
    provider: string,
    recoveryKey?: string,
    canCancel?: boolean,
  ): Promise<void>;
  settleClaimedJob(
    claim: QueueClaim,
    jobId: string,
    outcome: QueueJobOutcome,
    acknowledge: boolean,
  ): Promise<boolean>;

  // Admin-only methods (use admin client, no user auth)
  markRunning(jobId: string): Promise<void>;
  markSucceeded(jobId: string, result: Record<string, unknown>): Promise<void>;
  markFailed(
    jobId: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<void>;
  markDeadLetter(
    jobId: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<void>;
  incrementAttempt(
    jobId: string,
  ): Promise<{ attempt_count: number; max_attempts: number }>;
};

export function createJobService(options: {
  createUserClient: (accessToken: string) => LocalClient;
  getAdminClient: () => LocalClient;
}): JobService {
  function mapJobRow(row: Record<string, unknown>): BackgroundJob {
    return {
      id: row.id as string,
      workspace_id: row.workspace_id as string,
      project_id: (row.project_id as string) ?? null,
      canvas_id: (row.canvas_id as string) ?? null,
      session_id: (row.session_id as string) ?? null,
      thread_id: (row.thread_id as string) ?? null,
      queue_name: row.queue_name as string,
      job_type: row.job_type as BackgroundJob["job_type"],
      status: row.status as BackgroundJob["status"],
      payload: (row.payload as Record<string, unknown>) ?? {},
      result: (row.result as Record<string, unknown>) ?? null,
      error_code: (row.error_code as string) ?? null,
      error_message: (row.error_message as string) ?? null,
      attempt_count: row.attempt_count as number,
      max_attempts: row.max_attempts as number,
      created_by: row.created_by as string,
      created_at: row.created_at as string,
      updated_at: row.updated_at as string,
      started_at: (row.started_at as string) ?? null,
      completed_at: (row.completed_at as string) ?? null,
      failed_at: (row.failed_at as string) ?? null,
      canceled_at: (row.canceled_at as string) ?? null,
      vendor_prediction_id: (row.vendor_prediction_id as string) ?? null,
      vendor_name: (row.vendor_name as string) ?? null,
      ...(row.remote_cancel_status
        ? {
            remote_cancel_status: row.remote_cancel_status as NonNullable<
              BackgroundJob["remote_cancel_status"]
            >,
          }
        : {}),
      generation_completed_at: (row.generation_completed_at as string) ?? null,
      download_completed_at: (row.download_completed_at as string) ?? null,
      has_saved_output: Boolean(
        row.vendor_output && !row.download_completed_at,
      ),
    };
  }

  const SELECT_COLS =
    "id, workspace_id, project_id, canvas_id, session_id, thread_id, queue_name, job_type, status, payload, result, error_code, error_message, attempt_count, max_attempts, created_by, created_at, updated_at, started_at, completed_at, failed_at, canceled_at, vendor_prediction_id, vendor_name, generation_completed_at, download_completed_at, remote_cancel_status, vendor_output";

  return {
    async createJob(user, input) {
      const client = options.createUserClient(user.accessToken);
      const queueName = getExecutorRegistration(input.jobType)?.policy.queue;
      if (!queueName)
        throw new JobServiceError(
          "job_create_failed",
          "No queue is registered for this job type.",
          500,
        );

      const { data, error } = await client.operation("create_job_and_enqueue", {
        ...(input.idempotencyKey
          ? { p_idempotency_key: input.idempotencyKey }
          : {}),
        ...(input.strictIdempotency ? { p_strict_idempotency: true } : {}),
        p_workspace_id: input.workspaceId,
        p_project_id: input.projectId ?? null,
        p_canvas_id: input.canvasId ?? null,
        p_session_id: input.sessionId ?? null,
        p_thread_id: input.threadId ?? null,
        p_queue_name: queueName,
        p_job_type: input.jobType,
        p_payload: input.payload as Json,
        p_created_by: user.id,
      });

      const job = Array.isArray(data) ? data[0] : data;
      if (error?.code === "23505")
        throw new JobServiceError(
          "job_create_failed",
          "运行请求与已有请求冲突。",
          409,
        );
      if (error || !job) {
        const errorMessage =
          error && typeof error === "object" && "message" in error
            ? String(error.message)
            : "RPC returned no job row";
        structuredLogger.error("job_create_failed", {
          jobType: input.jobType,
          canvasId: input.canvasId,
          code:
            error && typeof error === "object" && "code" in error
              ? error.code
              : undefined,
          message: errorMessage,
        });
        if (
          /File type mismatch:|File type validation failed for|File is not a valid SVG|Could not detect file type|Invalid inline image encoding|MIME type .* is not allowed/.test(
            errorMessage,
          )
        ) {
          throw new JobServiceError(
            "job_create_failed",
            "上传文件类型校验失败，请重新上传正确格式的文件。",
            400,
          );
        }
        throw new JobServiceError(
          "job_create_failed",
          "Failed to create job record.",
          500,
        );
      }

      return mapJobRow(job as unknown as Record<string, unknown>);
    },

    async getJob(user, jobId) {
      const client = options.createUserClient(user.accessToken);
      const { data: job, error } = await client
        .from("background_jobs")
        .select(SELECT_COLS)
        .eq("id", jobId)
        .maybeSingle();

      if (error) {
        throw new JobServiceError(
          "job_query_failed",
          "Failed to query job.",
          500,
        );
      }
      if (!job) {
        throw new JobServiceError("job_not_found", "Job not found.", 404);
      }
      return mapJobRow(job as unknown as Record<string, unknown>);
    },

    async listJobs(user, filters) {
      const client = options.createUserClient(user.accessToken);
      let query = client
        .from("background_jobs")
        .select(SELECT_COLS)
        .eq("created_by", user.id)
        .order("created_at", { ascending: false })
        .limit(50);

      if (filters?.status) query = query.eq("status", filters.status);
      if (filters?.jobType) query = query.eq("job_type", filters.jobType);

      const { data: jobs, error } = await query;
      if (error) {
        throw new JobServiceError(
          "job_query_failed",
          "Failed to list jobs.",
          500,
        );
      }
      return (jobs ?? []).map((row) =>
        mapJobRow(row as unknown as Record<string, unknown>),
      );
    },

    async retrySavedOutputDownload(user, jobId, scope) {
      const database = options.createUserClient(user.accessToken).database;
      return database.transaction(
        (state) => {
          const job = tableRows(state, "background_jobs")[0];
          if (
            !job ||
            job.created_by !== user.id ||
            job.workspace_id !== scope.workspaceId ||
            job.canvas_id !== scope.canvasId ||
            job.job_type !== scope.jobType ||
            (job.payload as { node_id?: unknown } | undefined)?.node_id !==
              scope.nodeId
          )
            throw new JobServiceError(
              "job_not_found",
              "任务不存在或无权操作。",
              404,
            );
          if (job.status === "succeeded") return mapJobRow(job);
          if (job.status === "canceled" || job.cancel_requested)
            throw new JobServiceError(
              "job_retry_download_failed",
              "已取消的任务不支持重新下载。",
              409,
            );
          const output = job.vendor_output as { url?: unknown } | undefined;
          if (
            typeof output?.url !== "string" ||
            !output.url.trim() ||
            job.download_completed_at != null
          )
            throw new JobServiceError(
              "job_retry_download_failed",
              "该任务没有可恢复的已生成图片。",
              409,
            );
          scope.validateJob?.(job);
          if (job.status === "queued" || job.status === "running")
            return mapJobRow(job);
          if (job.status !== "failed" && job.status !== "dead_letter")
            throw new JobServiceError(
              "job_retry_download_failed",
              "该任务当前无法重新下载。",
              409,
            );
          const queue = getExecutorRegistration(scope.jobType)?.policy.queue;
          if (!queue || job.queue_name !== queue)
            throw new JobServiceError(
              "job_retry_download_failed",
              "该任务的下载队列不可用。",
              409,
            );
          Object.assign(job, {
            status: "queued",
            failed_at: null,
            error_code: null,
            error_message: null,
            result: { progress: "下载中", stage: "downloading" },
            updated_at: new Date().toISOString(),
          });
          if (
            !tableRows(state, "queue_messages").some(
              (entry) =>
                entry.queue === queue &&
                (entry.message as { job_id?: unknown } | undefined)?.job_id ===
                  jobId,
            )
          )
            enqueue(state, queue, {
              job_id: jobId,
              job_type: job.job_type,
              workspace_id: job.workspace_id,
              canvas_id: job.canvas_id,
              session_id: job.session_id,
            });
          return mapJobRow(job);
        },
        ["background_jobs", "queue_messages"],
        { table: "background_jobs", ids: [jobId] },
      );
    },

    async cancelJob(user, jobId) {
      const client = options.createUserClient(user.accessToken);
      const database = client.database;
      return database.withWriteLock(() => {
        const row = database.sqlite
          .prepare(
            "SELECT data FROM background_jobs WHERE id=? AND json_extract(data,'$.created_by')=?",
          )
          .get(jobId, user.id) as { data: string } | undefined;
        if (!row)
          throw new JobServiceError("job_not_found", "Job not found.", 404);
        const job = JSON.parse(row.data) as Record<string, unknown>;
        if (
          job.status === "canceled" ||
          (job.cancel_requested && job.remote_cancel_status === "pending")
        )
          return mapJobRow(job);
        const policy = getExecutorRegistration(
          job.job_type as BackgroundJobType,
        )?.policy;
        if (
          !(
            ["queued", "running"].includes(String(job.status)) ||
            (policy?.failureMode === "retry" && job.status === "failed")
          )
        ) {
          throw new JobServiceError("job_cancel_failed", "任务已经结束。", 409);
        }
        const submitted = Boolean(
          job.generation_started_at || job.vendor_prediction_id,
        );
        const now = new Date().toISOString();
        // Persisted capabilities also cover jobs submitted before policies declared provider support.
        const supportsRemoteCancel =
          policy?.cancel === "remote-ack" || job.remote_cancel_capable;
        const fields =
          submitted && supportsRemoteCancel
            ? {
                cancel_requested: true,
                remote_cancel_status: "pending",
                error_message: "已请求取消，远端状态待确认。",
              }
            : {
                status: "canceled",
                canceled_at: now,
                ...(submitted
                  ? {
                      remote_cancel_status: "local_stop",
                      error_message: "已停止本地等待，远端任务可能继续。",
                    }
                  : {}),
              };
        database.sqlite
          .prepare(
            "UPDATE background_jobs SET data=json_patch(data,?) WHERE id=?",
          )
          .run(JSON.stringify({ ...fields, updated_at: now }), jobId);
        return mapJobRow({ ...job, ...fields, updated_at: now });
      });
    },

    async getJobAdmin(jobId) {
      const admin = options.getAdminClient();
      const { data: job, error } = await admin
        .from("background_jobs")
        .select(SELECT_COLS)
        .eq("id", jobId)
        .maybeSingle();

      if (error) {
        throw new JobServiceError(
          "job_query_failed",
          "Failed to query job.",
          500,
        );
      }
      if (!job) {
        throw new JobServiceError("job_not_found", "Job not found.", 404);
      }
      return mapJobRow(job as unknown as Record<string, unknown>);
    },

    async claimJobForExecution(claim, jobId, increment) {
      const database = options.getAdminClient().database;
      return withQueueClaim(database.root, claim, () =>
        database.transaction(
          (state) => {
            const job = tableRows(state, "background_jobs")[0];
            if (
              !job ||
              !["queued", "running", "failed"].includes(String(job.status))
            )
              return null;
            const started = new Date().toISOString();
            const count = Number(job.attempt_count ?? 0) + Number(increment);
            Object.assign(job, {
              status: "running",
              attempt_count: count,
              started_at: started,
              updated_at: started,
            });
            return {
              attempt_count: count,
              max_attempts: Number(job.max_attempts ?? 3),
            };
          },
          ["background_jobs"],
          { table: "background_jobs", ids: [jobId] },
        ),
      );
    },
    async beginProviderSubmission(jobId, provider, recoveryKey, canCancel) {
      const database = options.getAdminClient().database;
      await database.withWriteLock(() => {
        const row = database.sqlite
          .prepare("SELECT job_type, status FROM background_jobs WHERE id=?")
          .get(jobId) as
          | { job_type: BackgroundJobType; status: BackgroundJobStatus }
          | undefined;
        const cancelPolicy = row
          ? getExecutorRegistration(row.job_type)?.policy.cancel
          : undefined;
        const recordRemoteCancel =
          canCancel &&
          (cancelPolicy === "remote-ack" ||
            cancelPolicy === "provider-remote-ack");
        const updated = database.sqlite
          .prepare(`UPDATE background_jobs SET data=json_patch(data,?)
          WHERE id=? AND status='running' AND json_extract(data,'$.generation_started_at') IS NULL
          AND coalesce(json_extract(data,'$.cancel_requested'),0)=0`)
          .run(
            JSON.stringify({
              generation_started_at: new Date().toISOString(),
              vendor_name: provider,
              ...(recordRemoteCancel ? { remote_cancel_capable: true } : {}),
              ...(recoveryKey ? { vendor_recovery_key: recoveryKey } : {}),
            }),
            jobId,
          );
        if (!updated.changes) {
          if (row?.status === "canceled")
            throw new JobCanceledError(
              "Job was canceled before provider submission.",
            );
          throw Object.assign(
            new Error(
              "Provider submission has already started or the job is no longer running.",
            ),
            { code: "provider_recovery_unavailable" },
          );
        }
      });
    },

    async settleClaimedJob(claim, jobId, outcome, acknowledge) {
      const database = options.getAdminClient().database;
      return withQueueClaim(database.root, claim, () =>
        database.transaction(
          (state) => {
            const job = tableRows(state, "background_jobs")[0];
            if (
              !job ||
              !["queued", "running", "failed"].includes(String(job.status))
            )
              return false;
            const now = new Date().toISOString();
            if (
              job.cancel_requested &&
              job.job_type !== "workflow_run" &&
              (outcome.status === "succeeded" || acknowledge)
            ) {
              Object.assign(job, {
                status: "canceled",
                canceled_at: now,
                remote_cancel_status: "local_stop",
                error_message: "已停止本地等待，未收到远端取消确认。",
                updated_at: now,
              });
            } else
              Object.assign(
                job,
                outcome.status === "succeeded"
                  ? {
                      status: outcome.status,
                      result: outcome.result,
                      completed_at: now,
                      error_code: null,
                      error_message: null,
                    }
                  : {
                      status: outcome.status,
                      failed_at: now,
                      error_code: outcome.errorCode,
                      error_message: outcome.errorMessage,
                    },
                { updated_at: now },
              );
            if (acknowledge) {
              const messages = tableRows(state, "queue_messages");
              const index = messages.findIndex(
                (message) =>
                  message.queue === claim.queue &&
                  message.msg_id === claim.messageId,
              );
              if (index >= 0) messages.splice(index, 1);
            }
            return true;
          },
          ["background_jobs", "queue_messages"],
          {
            table: "background_jobs",
            ids: [jobId],
            related: { queue_messages: [claim.messageId] },
          },
        ),
      );
    },

    // --- Admin-only methods (admin client, bypasses RLS) ---

    async markRunning(jobId) {
      const admin = options.getAdminClient();
      const { error } = await admin
        .from("background_jobs")
        .update({ status: "running", started_at: new Date().toISOString() })
        .eq("id", jobId)
        .in("status", ["queued", "failed", "running"]);
      if (error)
        throw new JobServiceError("job_query_failed", error.message, 500);
    },

    async markSucceeded(jobId, result) {
      const admin = options.getAdminClient();
      const { error } = await admin
        .from("background_jobs")
        .update({
          status: "succeeded",
          result: result as Json,
          completed_at: new Date().toISOString(),
          error_code: null,
          error_message: null,
        })
        .eq("id", jobId)
        .in("status", ["queued", "running", "failed"]);
      if (error)
        throw new JobServiceError("job_query_failed", error.message, 500);
    },

    async markFailed(jobId, errorCode, errorMessage) {
      const admin = options.getAdminClient();
      const { error } = await admin
        .from("background_jobs")
        .update({
          status: "failed",
          error_code: errorCode,
          error_message: errorMessage,
          failed_at: new Date().toISOString(),
        })
        .eq("id", jobId)
        .in("status", ["queued", "running", "failed"]);
      if (error)
        throw new JobServiceError("job_query_failed", error.message, 500);
    },

    async markDeadLetter(jobId, errorCode, errorMessage) {
      const admin = options.getAdminClient();
      const { error } = await admin
        .from("background_jobs")
        .update({
          status: "dead_letter",
          error_code: errorCode,
          error_message: errorMessage,
          failed_at: new Date().toISOString(),
        })
        .eq("id", jobId)
        .in("status", ["queued", "running", "failed"]);
      if (error)
        throw new JobServiceError("job_query_failed", error.message, 500);
    },

    async incrementAttempt(jobId) {
      const admin = options.getAdminClient();
      const { data, error } = await admin.operation(
        "increment_job_attempt" as never,
        {
          p_job_id: jobId,
        } as never,
      );

      if (error)
        throw new JobServiceError("job_query_failed", error.message, 500);

      const row: unknown = Array.isArray(data) ? data[0] : data;
      if (isAttemptRow(row)) {
        return {
          attempt_count: row.attempt_count,
          max_attempts: row.max_attempts ?? 3,
        };
      }
      throw new JobServiceError("job_not_found", "Job not found.", 404);
    },
  };
}

function isAttemptRow(
  value: unknown,
): value is { attempt_count: number; max_attempts?: number | null } {
  return (
    typeof value === "object" &&
    value !== null &&
    "attempt_count" in value &&
    typeof value.attempt_count === "number" &&
    (!("max_attempts" in value) ||
      value.max_attempts === null ||
      typeof value.max_attempts === "number")
  );
}
