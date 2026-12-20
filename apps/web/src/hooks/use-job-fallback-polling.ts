"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  type BackgroundJob,
  type StreamEvent,
  type ToolArtifact,
  isJobTerminal,
} from "@zora/shared";

import { clientLogger } from "../lib/client-logger";
import {
  legacyStorageKey,
  removeMigratedStorageItem,
  writeMigratedStorageItem,
} from "../lib/legacy-storage";
import { fetchJob, getAssetUrl } from "../lib/server-api";

// --- Constants ---

/** Interval between polling attempts (ms) */
const POLL_INTERVAL_MS = 5_000;
/** Maximum total polling duration before giving up (ms) */
const MAX_POLL_DURATION_MS = 31 * 60 * 1_000;

type PersistedJob = { jobId: string; jobType: string; sessionId: string };

function parsePersistedJobs(value: string | null): PersistedJob[] | null {
  if (value === null) return [];
  try {
    const entries: unknown = JSON.parse(value);
    if (!Array.isArray(entries)) return null;
    return entries.filter(
      (entry): entry is PersistedJob =>
        !!entry &&
        typeof entry.jobId === "string" &&
        typeof entry.jobType === "string" &&
        typeof entry.sessionId === "string",
    );
  } catch {
    return null;
  }
}

function pollingStorageKey(canvasId: string) {
  return `zora:pending-jobs:${canvasId}`;
}
function legacyPollingStorageKey(canvasId: string) {
  return legacyStorageKey(pollingStorageKey(canvasId));
}

function readPersistedJobs(canvasId: string): PersistedJob[] {
  try {
    const current = localStorage.getItem(pollingStorageKey(canvasId));
    const legacy = localStorage.getItem(legacyPollingStorageKey(canvasId));
    const parsedCurrent = parsePersistedJobs(current);
    const parsedLegacy = parsePersistedJobs(legacy);
    const jobs = parsedCurrent ?? [];
    const ids = new Set(jobs.map((job) => job.jobId));
    for (const job of parsedLegacy ?? [])
      if (!ids.has(job.jobId)) {
        jobs.push(job);
        ids.add(job.jobId);
      }
    if (legacy !== null && parsedCurrent && parsedLegacy)
      writeMigratedStorageItem(
        pollingStorageKey(canvasId),
        legacyPollingStorageKey(canvasId),
        JSON.stringify(jobs),
      );
    return jobs;
  } catch {
    return [];
  }
}

function persistJob(canvasId: string, job: PersistedJob) {
  try {
    if (
      !parsePersistedJobs(localStorage.getItem(pollingStorageKey(canvasId))) ||
      !parsePersistedJobs(
        localStorage.getItem(legacyPollingStorageKey(canvasId)),
      )
    )
      return;
    const jobs = readPersistedJobs(canvasId).filter(
      (entry) => entry.jobId !== job.jobId,
    );
    writeMigratedStorageItem(
      pollingStorageKey(canvasId),
      legacyPollingStorageKey(canvasId),
      JSON.stringify([...jobs, job]),
    );
  } catch {
    // Polling still works in this tab when browser storage is unavailable.
  }
}

function forgetJob(canvasId: string, jobId: string) {
  try {
    if (
      !parsePersistedJobs(localStorage.getItem(pollingStorageKey(canvasId))) ||
      !parsePersistedJobs(
        localStorage.getItem(legacyPollingStorageKey(canvasId)),
      )
    )
      return;
    const jobs = readPersistedJobs(canvasId).filter(
      (entry) => entry.jobId !== jobId,
    );
    if (jobs.length) {
      writeMigratedStorageItem(
        pollingStorageKey(canvasId),
        legacyPollingStorageKey(canvasId),
        JSON.stringify(jobs),
      );
    } else {
      removeMigratedStorageItem(
        pollingStorageKey(canvasId),
        legacyPollingStorageKey(canvasId),
      );
    }
  } catch {
    // Polling still works in this tab when browser storage is unavailable.
  }
}

// --- Types ---

type UseJobFallbackPollingOptions = {
  canvasId: string;
  /** Receives the generated artifact; videos are already inserted by the worker. */
  onJobSucceeded: (
    jobId: string,
    jobType: string,
    artifact: ToolArtifact | undefined,
    sessionId: string,
  ) => void | Promise<void>;
  onJobFailed: (job: BackgroundJob, sessionId: string) => void | Promise<void>;
  onJobProgress?: (job: BackgroundJob, sessionId: string) => void;
  onPollingStopped?: (jobId: string, sessionId: string) => void;
  /** Ref to the current access token — avoids stale closure issues */
  accessTokenRef: React.RefObject<string | undefined>;
};

type ActivePoll = {
  intervalId: ReturnType<typeof setInterval>;
};

// --- Hook ---

/**
 * Fallback polling for timed-out generation jobs.
 *
 * When the agent's generate_image/generate_video tool times out on the server
 * (poll timeout), the worker may still succeed later. This hook detects the
 * timeout from the `tool.completed` stream event and starts polling the job
 * API until the worker finishes, then returns its artifact to the caller.
 *
 * This prevents users from losing both their result and credits when the
 * backend times out but the worker eventually succeeds.
 *
 */
export function useJobFallbackPolling({
  canvasId,
  onJobSucceeded,
  onJobFailed,
  onJobProgress,
  onPollingStopped,
  accessTokenRef,
}: UseJobFallbackPollingOptions) {
  // Track active polls by jobId to avoid duplicates
  const activePollsRef = useRef<Map<string, ActivePoll>>(new Map());
  const settledJobsRef = useRef(new Set<string>());
  const [hasActiveJobs, setHasActiveJobs] = useState(false);

  // Keep callback ref current to avoid stale closures in intervals
  const callbacksRef = useRef({
    onJobSucceeded,
    onJobFailed,
    onJobProgress,
    onPollingStopped,
  });
  callbacksRef.current = {
    onJobSucceeded,
    onJobFailed,
    onJobProgress,
    onPollingStopped,
  };

  // Cleanup: stop all active polls on unmount
  // biome-ignore lint/correctness/useExhaustiveDependencies: polling belongs to the current canvas.
  useEffect(() => {
    settledJobsRef.current.clear();
    return () => {
      for (const [jobId, poll] of activePollsRef.current.entries()) {
        clearInterval(poll.intervalId);
        clientLogger.debug("job_fallback_polling_stopped", { jobId });
      }
      activePollsRef.current.clear();
      setHasActiveJobs(false);
    };
  }, [canvasId]);

  /**
   * Stop polling for a specific job and remove from active polls map.
   */
  const stopPolling = useCallback((jobId: string) => {
    const poll = activePollsRef.current.get(jobId);
    if (poll) {
      clearInterval(poll.intervalId);
      activePollsRef.current.delete(jobId);
      if (activePollsRef.current.size === 0) setHasActiveJobs(false);
    }
  }, []);

  /**
   * Start polling a specific job until it reaches a terminal state.
   */
  const startPolling = useCallback(
    (jobId: string, jobType: string, sessionId: string) => {
      // Guard against duplicate polling for the same job
      if (
        activePollsRef.current.has(jobId) ||
        settledJobsRef.current.has(jobId)
      ) {
        clientLogger.debug("job_fallback_polling_duplicate", { jobId });
        return;
      }

      persistJob(canvasId, { jobId, jobType, sessionId });

      const startedAt = Date.now();
      let inFlight = false;
      let lastProgress = "";
      clientLogger.debug("job_fallback_polling_started", {
        jobId,
        jobType,
        intervalMs: POLL_INTERVAL_MS,
      });

      const intervalId = setInterval(async () => {
        // Safety: check max duration
        const elapsed = Date.now() - startedAt;
        if (elapsed > MAX_POLL_DURATION_MS) {
          console.warn(
            `[job-fallback] Giving up on job ${jobId} after ${Math.round(elapsed / 1000)}s`,
          );
          stopPolling(jobId);
          callbacksRef.current.onPollingStopped?.(jobId, sessionId);
          return;
        }

        const token = accessTokenRef.current;
        if (!token) {
          return;
        }

        if (inFlight) return;
        inFlight = true;
        try {
          const { job } = await fetchJob(token, jobId);
          if (!activePollsRef.current.has(jobId)) return;

          if (job.status === "succeeded" && job.result) {
            let artifact: ToolArtifact | undefined;
            if (
              job.job_type === "image_generation" ||
              job.job_type === "video_generation"
            ) {
              const isVideo = job.job_type === "video_generation";
              const assetId =
                typeof job.result.asset_id === "string"
                  ? job.result.asset_id
                  : undefined;
              const signedUrl =
                typeof job.result.signed_url === "string"
                  ? job.result.signed_url
                  : undefined;
              const url =
                signedUrl ??
                (assetId ? (await getAssetUrl(token, assetId)).url : undefined);
              if (!url) {
                console.warn(
                  `[job-fallback] Image job ${jobId} succeeded without an asset URL`,
                );
                stopPolling(jobId);
                callbacksRef.current.onPollingStopped?.(jobId, sessionId);
                return;
              }
              const dimension = (value: unknown) =>
                typeof value === "number" && Number.isFinite(value) && value > 0
                  ? Math.max(1, Math.round(value))
                  : 1024;
              artifact = {
                type: isVideo ? "video" : "image",
                url,
                ...(assetId ? { assetId } : {}),
                ...(typeof job.result.mime_type === "string"
                  ? { mimeType: job.result.mime_type }
                  : { mimeType: isVideo ? "video/mp4" : "image/png" }),
                width: dimension(job.result.width),
                height: dimension(job.result.height),
                jobId,
                ...(typeof job.result.canvas_node_id === "string"
                  ? { canvasNodeId: job.result.canvas_node_id }
                  : {}),
                ...(typeof job.result.canvas_insert_error === "string"
                  ? { canvasInsertError: job.result.canvas_insert_error }
                  : {}),
                ...(isVideo && typeof job.result.duration_seconds === "number"
                  ? { durationSeconds: job.result.duration_seconds }
                  : {}),
              };
            }

            if (!activePollsRef.current.has(jobId)) return;
            await callbacksRef.current.onJobSucceeded(
              jobId,
              job.job_type ?? "unknown",
              artifact,
              sessionId,
            );
            settledJobsRef.current.add(jobId);
            forgetJob(canvasId, jobId);
            clientLogger.debug("job_fallback_polling_succeeded", {
              jobId,
              elapsedMs: elapsed,
            });
            stopPolling(jobId);
            return;
          }

          if (job.status !== "succeeded" && isJobTerminal(job)) {
            await callbacksRef.current.onJobFailed(job, sessionId);
            settledJobsRef.current.add(jobId);
            forgetJob(canvasId, jobId);
            clientLogger.debug("job_fallback_polling_failed", {
              jobId,
              status: job.status,
              errorCode: job.error_code,
              elapsedMs: elapsed,
            });
            stopPolling(jobId);
            return;
          }

          const progress = `${job.status}:${job.attempt_count}:${job.generation_completed_at}:${job.download_completed_at}`;
          if (progress !== lastProgress) {
            callbacksRef.current.onJobProgress?.(job, sessionId);
            lastProgress = progress;
          }
        } catch (err) {
          // Network error or API error — log but continue polling
          // (transient errors should not stop the recovery mechanism)
          console.warn(`[job-fallback] Poll error for job ${jobId}:`, err);
        } finally {
          inFlight = false;
        }
      }, POLL_INTERVAL_MS);

      activePollsRef.current.set(jobId, {
        intervalId,
      });
      setHasActiveJobs(true);
    },
    [accessTokenRef, canvasId, stopPolling],
  );

  useEffect(() => {
    for (const job of readPersistedJobs(canvasId)) {
      startPolling(job.jobId, job.jobType, job.sessionId);
    }
  }, [canvasId, startPolling]);

  /**
   * Check a stream event for timed-out generation jobs.
   * Call this for every stream event received from the WebSocket.
   */
  const checkForTimedOutJobs = useCallback(
    (event: StreamEvent, sessionId: string) => {
      if (event.type !== "tool.completed") return;

      const output = event.output;
      if (!output) return;

      const error = output.error;
      const jobId = output.jobId;
      const jobType = output.jobType;

      // Only trigger fallback for timeout errors with a valid jobId
      if (
        (output.jobPending !== true &&
          (typeof error !== "string" ||
            !error.toLowerCase().includes("timed out"))) ||
        typeof jobId !== "string" ||
        !jobId
      ) {
        return;
      }

      const resolvedJobType = typeof jobType === "string" ? jobType : "unknown";
      startPolling(jobId, resolvedJobType, sessionId);
    },
    [startPolling],
  );

  return { checkForTimedOutJobs, startPolling, hasActiveJobs };
}
