import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useJobFallbackPolling } from "@/hooks/use-job-fallback-polling";
import { fetchJob, getAssetUrl } from "@/lib/server-api";
import type { BackgroundJob, StreamEvent } from "@zora/shared";
import type { RefObject } from "react";

vi.mock("@/lib/server-api", () => ({
  fetchJob: vi.fn(),
  getAssetUrl: vi.fn(),
}));

const timeoutEvent: StreamEvent = {
  type: "tool.completed",
  runId: "run-1",
  toolCallId: "call-1",
  toolName: "generate_image",
  output: {
    error: "Job timed out after 60s",
    jobId: "job-1",
    jobType: "image_generation",
  },
  timestamp: "2026-11-01T00:00:00.000Z",
};

function job(overrides: Partial<BackgroundJob> = {}): BackgroundJob {
  return {
    id: "job-1",
    job_type: "image_generation",
    status: "running",
    attempt_count: 1,
    max_attempts: 3,
    error_code: null,
    error_message: null,
    ...overrides,
  } as BackgroundJob;
}

async function tick(ms = 5000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("useJobFallbackPolling", () => {
  it("tracks only the active-job boundary and clears it at a terminal state", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchJob).mockResolvedValue({ job: job({ status: "canceled" }) });
    const { result, unmount } = renderHook(() =>
      useJobFallbackPolling({
        canvasId: "canvas-1",
        onJobSucceeded: vi.fn(),
        onJobFailed: vi.fn(),
        accessTokenRef: { current: "token" } as RefObject<string | undefined>,
      }),
    );
    expect(result.current.hasActiveJobs).toBe(false);
    act(() =>
      result.current.startPolling("job-1", "image_generation", "session-1"),
    );
    expect(result.current.hasActiveJobs).toBe(true);
    await tick();
    expect(result.current.hasActiveJobs).toBe(false);
    unmount();
  });

  it("recovers a pending video tool with its artifact after the worker inserts it", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchJob).mockResolvedValue({
      job: job({
        job_type: "video_generation",
        status: "succeeded",
        result: {
          signed_url: "https://cdn/video.mp4",
          mime_type: "video/mp4",
          width: 1280,
          height: 720,
          duration_seconds: 8,
        },
      }),
    });
    const onJobSucceeded = vi.fn();
    const { result, unmount } = renderHook(() =>
      useJobFallbackPolling({
        canvasId: "canvas-1",
        onJobSucceeded,
        onJobFailed: vi.fn(),
        accessTokenRef: { current: "token" },
      }),
    );
    act(() =>
      result.current.checkForTimedOutJobs(
        {
          ...timeoutEvent,
          toolName: "generate_video",
          output: {
            jobId: "job-1",
            jobType: "video_generation",
            jobPending: true,
          },
        },
        "session-1",
      ),
    );
    await tick();
    expect(onJobSucceeded).toHaveBeenCalledWith(
      "job-1",
      "video_generation",
      expect.objectContaining({
        type: "video",
        url: "https://cdn/video.mp4",
        durationSeconds: 8,
      }),
      "session-1",
    );
    unmount();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    localStorage.removeItem("zora:pending-jobs:canvas-1");
  });

  it("returns a completed image job as an artifact for the canvas insertion path", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchJob).mockResolvedValue({
      job: {
        id: "job-1",
        job_type: "image_generation",
        status: "succeeded",
        result: {
          asset_id: "asset-1",
          canvas_node_id: "node-1",
          signed_url: "https://cdn.example/image.png",
          width: 640,
          height: 480,
          mime_type: "image/webp",
        },
      } as never,
    });
    const onJobSucceeded = vi.fn();
    const accessTokenRef = {
      current: "token",
    } as RefObject<string | undefined>;
    const { result, unmount } = renderHook(() =>
      useJobFallbackPolling({
        canvasId: "canvas-1",
        onJobSucceeded,
        onJobFailed: vi.fn(),
        accessTokenRef,
      }),
    );
    const timeoutEvent: StreamEvent = {
      type: "tool.completed",
      runId: "run-1",
      toolCallId: "call-1",
      toolName: "generate_image",
      output: {
        error: "Job timed out after 60s",
        jobId: "job-1",
        jobType: "image_generation",
      },
      timestamp: "2026-11-01T00:00:00.000Z",
    };

    act(() => result.current.checkForTimedOutJobs(timeoutEvent, "session-1"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(fetchJob).toHaveBeenCalledWith("token", "job-1");
    expect(onJobSucceeded).toHaveBeenCalledWith(
      "job-1",
      "image_generation",
      {
        type: "image",
        assetId: "asset-1",
        canvasNodeId: "node-1",
        jobId: "job-1",
        url: "https://cdn.example/image.png",
        mimeType: "image/webp",
        width: 640,
        height: 480,
      },
      "session-1",
    );
    expect(getAssetUrl).not.toHaveBeenCalled();
    unmount();
  });

  it("keeps polling when inserting a completed image fails", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchJob).mockResolvedValue({
      job: {
        id: "job-1",
        job_type: "image_generation",
        status: "succeeded",
        result: {
          asset_id: "asset-1",
          signed_url: "https://cdn.example/image.png",
          width: 640,
          height: 480,
        },
      } as never,
    });
    const onJobSucceeded = vi
      .fn()
      .mockRejectedValueOnce(new Error("image download failed"))
      .mockResolvedValueOnce(undefined);
    const accessTokenRef = {
      current: "token",
    } as RefObject<string | undefined>;
    const { result, unmount } = renderHook(() =>
      useJobFallbackPolling({
        canvasId: "canvas-1",
        onJobSucceeded,
        onJobFailed: vi.fn(),
        accessTokenRef,
      }),
    );
    const timeoutEvent: StreamEvent = {
      type: "tool.completed",
      runId: "run-1",
      toolCallId: "call-1",
      toolName: "generate_image",
      output: {
        error: "Job timed out after 240s",
        jobId: "job-1",
        jobType: "image_generation",
      },
      timestamp: "2026-11-01T00:00:00.000Z",
    };

    act(() => result.current.checkForTimedOutJobs(timeoutEvent, "session-1"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(fetchJob).toHaveBeenCalledTimes(2);
    expect(onJobSucceeded).toHaveBeenCalledTimes(2);
    unmount();
  });

  it.each(["dead_letter", "failed", "canceled"] as const)(
    "reports terminal %s once, with its error and original session",
    async (status) => {
      vi.useFakeTimers();
      const failedJob = job({
        status,
        attempt_count: 3,
        error_code: "api_error",
        error_message: "HTTP 451",
      });
      vi.mocked(fetchJob).mockResolvedValue({ job: failedJob });
      const onJobFailed = vi.fn();
      const { result, unmount } = renderHook(() =>
        useJobFallbackPolling({
          canvasId: "canvas-1",
          accessTokenRef: { current: "token" },
          onJobSucceeded: vi.fn(),
          onJobFailed,
        }),
      );
      act(() => {
        result.current.checkForTimedOutJobs(timeoutEvent, "original-session");
        result.current.checkForTimedOutJobs(timeoutEvent, "other-session");
      });
      await tick();
      act(() =>
        result.current.checkForTimedOutJobs(timeoutEvent, "other-session"),
      );
      await tick(15_000);
      expect(onJobFailed).toHaveBeenCalledExactlyOnceWith(
        failedJob,
        "original-session",
      );
      expect(fetchJob).toHaveBeenCalledTimes(1);
      unmount();
    },
  );

  it("continues after a retryable failure and only reports changed progress", async () => {
    vi.useFakeTimers();
    const waiting = job({ job_type: "video_generation", status: "failed" });
    const retrying = job({
      job_type: "video_generation",
      status: "running",
      attempt_count: 2,
    });
    vi.mocked(fetchJob)
      .mockResolvedValueOnce({ job: waiting })
      .mockResolvedValue({ job: retrying });
    const onJobFailed = vi.fn();
    const onJobProgress = vi.fn();
    const { result, unmount } = renderHook(() =>
      useJobFallbackPolling({
        canvasId: "canvas-1",
        accessTokenRef: { current: "token" },
        onJobSucceeded: vi.fn(),
        onJobFailed,
        onJobProgress,
      }),
    );
    act(() => result.current.checkForTimedOutJobs(timeoutEvent, "session-1"));
    await tick(20_000);
    expect(onJobFailed).not.toHaveBeenCalled();
    expect(onJobProgress.mock.calls).toEqual([
      [waiting, "session-1"],
      [retrying, "session-1"],
    ]);
    expect(fetchJob).toHaveBeenCalledTimes(4);
    unmount();
  });

  it("does not overlap requests or notify after unmount", async () => {
    vi.useFakeTimers();
    let resolve!: (value: { job: BackgroundJob }) => void;
    vi.mocked(fetchJob).mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const onJobFailed = vi.fn();
    const { result, unmount } = renderHook(() =>
      useJobFallbackPolling({
        canvasId: "canvas-1",
        accessTokenRef: { current: "token" },
        onJobSucceeded: vi.fn(),
        onJobFailed,
      }),
    );
    act(() => result.current.checkForTimedOutJobs(timeoutEvent, "session-1"));
    await tick(20_000);
    expect(fetchJob).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => resolve({ job: job({ status: "dead_letter" }) }));
    expect(onJobFailed).not.toHaveBeenCalled();
  });

  it("keeps concurrent jobs independent and handles missing failure details", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchJob).mockImplementation(async (_token, id) => ({
      job: job({ id, status: "dead_letter" }),
    }));
    const onJobFailed = vi.fn();
    const { result, unmount } = renderHook(() =>
      useJobFallbackPolling({
        canvasId: "canvas-1",
        accessTokenRef: { current: "token" },
        onJobSucceeded: vi.fn(),
        onJobFailed,
      }),
    );
    act(() => {
      result.current.checkForTimedOutJobs(timeoutEvent, "session-1");
      result.current.checkForTimedOutJobs(
        { ...timeoutEvent, output: { ...timeoutEvent.output, jobId: "job-2" } },
        "session-2",
      );
    });
    await tick();
    expect(onJobFailed).toHaveBeenCalledWith(
      expect.objectContaining({ id: "job-1", error_message: null }),
      "session-1",
    );
    expect(onJobFailed).toHaveBeenCalledWith(
      expect.objectContaining({ id: "job-2", error_code: null }),
      "session-2",
    );
    unmount();
  });

  it("reports a paused sync instead of a job failure when the polling limit expires", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchJob).mockResolvedValue({ job: job() });
    const onJobFailed = vi.fn();
    const onPollingStopped = vi.fn();
    const { result, unmount } = renderHook(() =>
      useJobFallbackPolling({
        canvasId: "canvas-1",
        accessTokenRef: { current: "token" },
        onJobSucceeded: vi.fn(),
        onJobFailed,
        onPollingStopped,
      }),
    );
    act(() => result.current.checkForTimedOutJobs(timeoutEvent, "session-1"));
    await tick(1_865_000);
    expect(onPollingStopped).toHaveBeenCalledExactlyOnceWith(
      "job-1",
      "session-1",
    );
    expect(onJobFailed).not.toHaveBeenCalled();
    unmount();
  });

  it("restores pending image jobs after a page remount and stops on the first failure", async () => {
    vi.useFakeTimers();
    localStorage.setItem(
      "zora:pending-jobs:canvas-1",
      JSON.stringify([
        { jobId: "job-1", jobType: "image_generation", sessionId: "session-1" },
      ]),
    );
    const failed = job({ status: "failed", attempt_count: 1 });
    vi.mocked(fetchJob).mockResolvedValue({ job: failed });
    const onJobFailed = vi.fn();
    const { unmount } = renderHook(() =>
      useJobFallbackPolling({
        canvasId: "canvas-1",
        accessTokenRef: { current: "token" },
        onJobSucceeded: vi.fn(),
        onJobFailed,
      }),
    );
    await tick();
    expect(onJobFailed).toHaveBeenCalledExactlyOnceWith(failed, "session-1");
    expect(localStorage.getItem("zora:pending-jobs:canvas-1")).toBeNull();
    unmount();
  });

  it("polls a pending tool response without a fabricated timeout error", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchJob).mockResolvedValue({ job: job() });
    const { result, unmount } = renderHook(() =>
      useJobFallbackPolling({
        canvasId: "canvas-1",
        accessTokenRef: { current: "token" },
        onJobSucceeded: vi.fn(),
        onJobFailed: vi.fn(),
      }),
    );
    act(() =>
      result.current.checkForTimedOutJobs(
        {
          ...timeoutEvent,
          output: {
            jobId: "job-1",
            jobType: "image_generation",
            jobPending: true,
          },
        },
        "session-1",
      ),
    );
    await tick();
    expect(fetchJob).toHaveBeenCalledExactlyOnceWith("token", "job-1");
    unmount();
  });
});

it("merges legacy pending jobs and prefers the current entry for a duplicate ID", () => {
  localStorage.clear();
  const current = {
    jobId: "one",
    jobType: "image_generation",
    sessionId: "new",
  };
  const old = { jobId: "two", jobType: "video_generation", sessionId: "old" };
  localStorage.setItem("zora:pending-jobs:canvas-1", JSON.stringify([current]));
  localStorage.setItem(
    "loomic:pending-jobs:canvas-1",
    JSON.stringify([{ ...current, sessionId: "old" }, old, old]),
  );
  const { unmount } = renderHook(() =>
    useJobFallbackPolling({
      canvasId: "canvas-1",
      accessTokenRef: { current: "token" },
      onJobSucceeded: vi.fn(),
      onJobFailed: vi.fn(),
    }),
  );
  expect(
    JSON.parse(localStorage.getItem("zora:pending-jobs:canvas-1") ?? "null"),
  ).toEqual([current, old]);
  expect(localStorage.getItem("loomic:pending-jobs:canvas-1")).toBeNull();
  unmount();
  localStorage.clear();
});

it("recovers valid pending jobs while preserving corrupted old data", () => {
  localStorage.clear();
  const current = {
    jobId: "one",
    jobType: "image_generation",
    sessionId: "new",
  };
  localStorage.setItem("zora:pending-jobs:canvas-1", JSON.stringify([current]));
  localStorage.setItem("loomic:pending-jobs:canvas-1", "broken");
  const { result, unmount } = renderHook(() =>
    useJobFallbackPolling({
      canvasId: "canvas-1",
      accessTokenRef: { current: "token" },
      onJobSucceeded: vi.fn(),
      onJobFailed: vi.fn(),
    }),
  );
  expect(result.current.hasActiveJobs).toBe(true);
  expect(localStorage.getItem("loomic:pending-jobs:canvas-1")).toBe("broken");
  expect(localStorage.getItem("zora:pending-jobs:canvas-1")).toBe(
    JSON.stringify([current]),
  );
  unmount();
  localStorage.clear();
});

it("migrates an old pending job and removes both keys after it finishes", async () => {
  localStorage.clear();
  vi.useFakeTimers();
  const entry = {
    jobId: "job-1",
    jobType: "image_generation",
    sessionId: "session-1",
  };
  localStorage.setItem("loomic:pending-jobs:canvas-1", JSON.stringify([entry]));
  vi.mocked(fetchJob).mockResolvedValue({ job: job({ status: "failed" }) });
  const { unmount } = renderHook(() =>
    useJobFallbackPolling({
      canvasId: "canvas-1",
      accessTokenRef: { current: "token" },
      onJobSucceeded: vi.fn(),
      onJobFailed: vi.fn(),
    }),
  );
  expect(localStorage.getItem("zora:pending-jobs:canvas-1")).toBe(
    JSON.stringify([entry]),
  );
  localStorage.setItem("loomic:pending-jobs:canvas-1", JSON.stringify([entry]));
  await tick();
  expect(localStorage.getItem("zora:pending-jobs:canvas-1")).toBeNull();
  expect(localStorage.getItem("loomic:pending-jobs:canvas-1")).toBeNull();
  unmount();
  vi.useRealTimers();
  localStorage.clear();
});
