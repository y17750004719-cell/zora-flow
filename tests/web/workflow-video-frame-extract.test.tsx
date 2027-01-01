import {
  computeTailFrameTime,
  extractVideoFrameAt,
  formatFrameTimecode,
  loadSameOriginVideoSource,
} from "@/components/workflow/utils/video-frame-extract";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function media({
  duration = 2,
  width = 320,
  height = 180,
  fail = false,
  seek = true,
} = {}) {
  let time = 0;
  const times: number[] = [];
  vi.spyOn(HTMLMediaElement.prototype, "src", "set").mockImplementation(
    function (this: HTMLVideoElement) {
      this.dispatchEvent(new Event(fail ? "error" : "loadeddata"));
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockReturnValue(
    duration,
  );
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(2);
  vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(
    width,
  );
  vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(
    height,
  );
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(
    () => time,
  );
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation(
    function (this: HTMLVideoElement, next) {
      time = next;
      times.push(next);
      if (seek) this.dispatchEvent(new Event("seeked"));
    },
  );
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {});
  const load = vi
    .spyOn(HTMLMediaElement.prototype, "load")
    .mockImplementation(() => {});
  const remove = vi.spyOn(HTMLVideoElement.prototype, "remove");
  const removeAttribute = vi.spyOn(
    HTMLVideoElement.prototype,
    "removeAttribute",
  );
  const canvases: HTMLCanvasElement[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    getImageData: () => ({
      data: [time > duration - 0.1 ? 0 : 128, 0, 0, 255],
    }),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback,
  ) {
    canvases.push(this);
    callback(new Blob(["frame"], { type: "image/png" }));
  });
  return { times, pause, load, remove, removeAttribute, canvases };
}

it("loads local media as an authenticated blob and releases its URL", async () => {
  const revoke = vi.fn();
  const fetch = vi.fn().mockResolvedValue(
    new Response(new Uint8Array([1, 2, 3]), {
      headers: { "Content-Type": "video/mp4" },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => "blob:video"),
    revokeObjectURL: revoke,
  });
  const signal = new AbortController().signal;
  const source = await loadSameOriginVideoSource("asset", "test", signal);
  expect(fetch).toHaveBeenCalledWith(
    expect.stringContaining("/api/uploads/asset/file"),
    expect.objectContaining({
      headers: { Authorization: "Bearer test" },
      signal,
    }),
  );
  expect(source.url).toBe("blob:video");
  source.release();
  expect(revoke).toHaveBeenCalledWith("blob:video");
});

it("uses an independent CORS URL for a response over the blob budget", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(null, { headers: { "Content-Length": "268435457" } }),
      ),
  );
  const source = await loadSameOriginVideoSource(
    "asset",
    "test",
    new AbortController().signal,
  );
  expect(source.url).toContain("/api/uploads/asset/file?frame-preview=");
});

it("captures the first frame, backs away from a black tail and releases pixel buffers", async () => {
  const { times, pause, load, remove, removeAttribute, canvases } = media();
  const signal = new AbortController().signal;
  expect(await extractVideoFrameAt("blob:test", "first", signal)).toMatchObject(
    { width: 320, height: 180, timeSeconds: 0 },
  );
  const tail = await extractVideoFrameAt("blob:test", "last", signal);
  expect(times).toEqual([1.95, 1.85]);
  expect(formatFrameTimecode(tail.timeSeconds)).toBe("00:01.850");
  expect(computeTailFrameTime(0.02)).toBe(0);
  expect(
    canvases.every((canvas) => canvas.width === 1 && canvas.height === 1),
  ).toBe(true);
  expect(removeAttribute).toHaveBeenCalledWith("src");
  expect(remove).toHaveBeenCalledTimes(2);
  expect(pause).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenCalledTimes(2);
});

it.each([
  [{ duration: Number.NaN }, "视频时长或分辨率无效"],
  [{ width: 8192, height: 8192 }, "视频单帧分辨率超过上限"],
  [{ fail: true }, "视频解码失败"],
] as const)(
  "surfaces invalid media and disposes the decoder (%j)",
  async (options, message) => {
    const { removeAttribute, load } = media(options);
    await expect(
      extractVideoFrameAt(
        "blob:invalid",
        "first",
        new AbortController().signal,
      ),
    ).rejects.toThrow(message);
    expect(removeAttribute).toHaveBeenCalledWith("src");
    expect(load).toHaveBeenCalledOnce();
  },
);

it("reports a timed-out seek and cleans up", async () => {
  vi.useFakeTimers();
  const { load } = media({ seek: false });
  const failure = expect(
    extractVideoFrameAt("blob:slow", 0.3, new AbortController().signal),
  ).rejects.toThrow("视频定位超时");
  await vi.advanceTimersByTimeAsync(10_000);
  await failure;
  expect(load).toHaveBeenCalledOnce();
});
