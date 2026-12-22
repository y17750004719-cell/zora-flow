import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readMp4Metadata,
  resolveAsyncVideo,
} from "../../../../../apps/server/src/features/jobs/executors/async-video.js";
import type { VideoProvider } from "../../../../../apps/server/src/generation/types.js";
import { GenerationError } from "../../../../../apps/server/src/generation/utils.js";

const params = { model: "zhenzhen-video-gk-v15", prompt: "A cat", duration: 6 };
function provider() {
  return {
    name: "ZHENZHEN/z-video",
    models: [],
    generate: vi.fn(),
    createPrediction: vi.fn(async () => ({
      id: "task-1",
      status: "starting" as const,
    })),
    getPrediction: vi.fn(async () => ({
      id: "task-1",
      status: "succeeded" as const,
      output: "https://cdn/video.mp4",
    })),
  } satisfies VideoProvider;
}
afterEach(() => vi.useRealTimers());

describe("async video recovery", () => {
  it("saves the task ID before polling and retries transient query failures", async () => {
    vi.useFakeTimers();
    const p = provider();
    const persist = vi.fn(async () => {});
    p.getPrediction.mockRejectedValueOnce(
      new GenerationError(p.name, "provider_query_unavailable", "503"),
    );
    const result = resolveAsyncVideo(p, params, {}, persist);
    await vi.advanceTimersByTimeAsync(0);
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({ vendor_prediction_id: "task-1" }),
    );
    expect(persist.mock.invocationCallOrder[1]).toBeLessThan(
      p.getPrediction.mock.invocationCallOrder[0] ?? 0,
    );
    await vi.advanceTimersByTimeAsync(5000);
    await expect(result).resolves.toMatchObject({
      url: "https://cdn/video.mp4",
    });
    expect(p.createPrediction).toHaveBeenCalledOnce();
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({
        vendor_output: expect.objectContaining({
          url: "https://cdn/video.mp4",
        }),
      }),
    );
  });

  it("resumes a persisted task or output without another submission", async () => {
    const p = provider();
    await resolveAsyncVideo(
      p,
      params,
      { vendor_prediction_id: "task-1", attempt_count: 2 },
      vi.fn(async () => {}),
    );
    expect(p.createPrediction).not.toHaveBeenCalled();
    p.getPrediction.mockClear();
    await expect(
      resolveAsyncVideo(
        p,
        params,
        {
          vendor_output: {
            url: "https://cdn/video.mp4",
            width: 10,
            height: 20,
            duration_seconds: 6,
          },
        },
        vi.fn(),
      ),
    ).resolves.toMatchObject({ width: 10, height: 20 });
    expect(p.getPrediction).not.toHaveBeenCalled();
    await expect(
      resolveAsyncVideo(
        p,
        params,
        { generation_started_at: new Date().toISOString() },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ code: "provider_recovery_unavailable" });
    expect(p.createPrediction).not.toHaveBeenCalled();
  });

  it("stops before submission when recording the start fails", async () => {
    const p = provider();
    await expect(
      resolveAsyncVideo(
        p,
        params,
        {},
        vi.fn(async () => {
          throw new Error("disk full");
        }),
      ),
    ).rejects.toThrow("disk full");
    expect(p.createPrediction).not.toHaveBeenCalled();
  });

  it("never queries or submits when a persisted connection identity no longer matches", async () => {
    const p = { ...provider(), recoveryKey: "current" };
    await expect(
      resolveAsyncVideo(
        p,
        params,
        { vendor_recovery_key: "old", vendor_prediction_id: "task-1" },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ code: "provider_recovery_unavailable" });
    expect(p.getPrediction).not.toHaveBeenCalled();
    expect(p.createPrediction).not.toHaveBeenCalled();
  });

  it("fails a lost submission receipt without attempting another submission", async () => {
    const p = provider();
    p.createPrediction.mockRejectedValueOnce(new Error("connection reset"));
    const persist = vi.fn();
    await expect(
      resolveAsyncVideo(p, params, {}, persist),
    ).rejects.toMatchObject({ code: "provider_recovery_unavailable" });
    await expect(
      resolveAsyncVideo(p, params, persist.mock.calls[0]?.[0], persist),
    ).rejects.toMatchObject({ code: "provider_recovery_unavailable" });
    expect(p.createPrediction).toHaveBeenCalledOnce();
  });

  it("reads MP4 dimensions and duration while tolerating incomplete metadata", () => {
    const mvhd = Buffer.alloc(28);
    mvhd.writeUInt32BE(28);
    mvhd.write("mvhd", 4);
    mvhd.writeUInt32BE(1000, 20);
    mvhd.writeUInt32BE(6250, 24);
    const tkhd = Buffer.alloc(92);
    tkhd.writeUInt32BE(92);
    tkhd.write("tkhd", 4);
    tkhd.writeUInt32BE(1280 * 65536, 84);
    tkhd.writeUInt32BE(720 * 65536, 88);
    const moov = Buffer.concat([Buffer.alloc(8), mvhd, tkhd]);
    moov.writeUInt32BE(moov.length);
    moov.write("moov", 4);
    expect(readMp4Metadata(moov)).toEqual({
      width: 1280,
      height: 720,
      durationSeconds: 6.25,
    });
    expect(readMp4Metadata(Buffer.from("invalid"))).toEqual({});
    expect(readMp4Metadata(moov.subarray(0, 30))).toEqual({});
  });
});

it.each([
  [{ cause: { status: "404" } }, "provider_generation_failed"],
  [{ response: { status: 403 } }, "provider_generation_failed"],
  [{ status: 408 }, "provider_recovery_unavailable"],
  [{ status: 503 }, "provider_recovery_unavailable"],
])("classifies asynchronous video rejection %j", async (details, code) => {
  const p = provider();
  vi.mocked(p.createPrediction).mockRejectedValueOnce(
    Object.assign(new Error("fixture"), details),
  );
  await expect(resolveAsyncVideo(p, params, {}, vi.fn())).rejects.toMatchObject(
    {
      code,
      ...(code === "provider_generation_failed" && "cause" in details
        ? { message: expect.stringContaining("不会扣费") }
        : {}),
    },
  );
  expect(p.getPrediction).not.toHaveBeenCalled();
});
