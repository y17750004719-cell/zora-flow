import { afterEach, describe, expect, it, vi } from "vitest";

import {
  aspectRatioToDimensions,
  downloadImageBuffer,
  extractProviderErrorStatus,
  fetchAsBase64,
  formatProviderHttpError,
  getImageDimensions,
  getPredictionOutputUrl,
  invokeProvider,
} from "../../../apps/server/src/generation/utils.js";

it("stops waiting when the caller aborts a provider that ignores the signal", async () => {
  const controller = new AbortController();
  const reason = new Error("job canceled");
  const invoke = vi.fn(() => new Promise<never>(() => {}));
  const result = invokeProvider(controller.signal, invoke);
  expect(invoke).toHaveBeenCalledOnce();
  controller.abort(reason);
  await expect(result).rejects.toBe(reason);
});

describe("getPredictionOutputUrl", () => {
  const url = "https://cdn.example/image.png";

  it("accepts a URL or the first result from a provider list", () => {
    expect(getPredictionOutputUrl(url)).toBe(url);
    expect(getPredictionOutputUrl([url, "https://cdn.example/other.png"])).toBe(
      url,
    );
  });

  it("treats an absent or empty first result as missing", () => {
    expect(getPredictionOutputUrl(undefined)).toBeUndefined();
    expect(getPredictionOutputUrl(null)).toBeUndefined();
    expect(getPredictionOutputUrl([])).toBeUndefined();
    expect(getPredictionOutputUrl(["", url])).toBeUndefined();
  });
});

it("scales 4K OpenAI dimensions to provider limits and aligns to 16 pixels", () => {
  const params = {
    model: "gpt-image-1",
    prompt: "landscape",
    resolution: "4k",
    aspectRatio: "1:1",
  };
  expect(getImageDimensions(params)).toEqual({ width: 4096, height: 4096 });
  expect(getImageDimensions(params, true)).toEqual({
    width: 2880,
    height: 2880,
  });
});

describe("fetchAsBase64", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("converts hosted input bytes and preserves MIME information with a caller signal", async () => {
    const url = "https://cdn.example/reference.png";
    const signal = new AbortController().signal;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("image", { headers: { "content-type": "image/png" } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchAsBase64("fixture", url, signal)).resolves.toEqual({
      data: "aW1hZ2U=",
      mimeType: "image/png",
    });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(url, { signal });
  });

  it("preserves provider context when the reference download fails", async () => {
    const url = "https://cdn.example/reference.png";
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("offline")),
    );
    await expect(fetchAsBase64("fixture", url)).rejects.toMatchObject({
      provider: "fixture",
      code: "input_fetch_error",
      message: "Failed to fetch input: offline",
    });
  });
});

describe("aspectRatioToDimensions", () => {
  it("keeps high-resolution dimensions within the 8.3 MP limit", () => {
    const { width, height } = aspectRatioToDimensions("16:9", 3840, 8_294_400);

    expect(width * height).toBeLessThanOrEqual(8_294_400);
    expect(width % 64).toBe(0);
    expect(height % 64).toBe(0);
  });

  it.each([
    ["1:1", 2048, 2048, 2048],
    ["16:9", 2048, 2048, 1152],
    ["9:16", 2048, 1152, 2048],
    ["1:1", 4096, 4096, 4096],
    ["16:9", 4096, 4096, 2304],
  ])("preserves %s at base size %i", (ratio, base, width, height) => {
    expect(aspectRatioToDimensions(ratio, base)).toEqual({ width, height });
  });
});

describe("downloadImageBuffer", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("decodes provider base64 data URLs without making a network request", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    const buffer = await downloadImageBuffer(
      "data:image/png;base64,aW1hZ2U=",
      "image download failed",
    );

    expect(buffer.toString()).toBe("image");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("downloads hosted image URLs", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("image bytes", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const buffer = await downloadImageBuffer(
      "https://cdn.example/image.png",
      "image download failed",
    );

    expect(buffer.toString()).toBe("image bytes");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://cdn.example/image.png",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("aborts hosted image downloads that exceed 120 seconds", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const download = downloadImageBuffer(
      "https://cdn.example/slow.png",
      "image download failed",
    );
    const rejection = expect(download).rejects.toThrow(
      "image download timed out after 120 seconds",
    );
    await vi.advanceTimersByTimeAsync(119_999);
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rejection;
  });

  it("propagates caller cancellation to an active download", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason),
            { once: true },
          );
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const download = downloadImageBuffer(
      "https://cdn.example/image.png",
      "image download failed",
      controller.signal,
    );
    const rejection = expect(download).rejects.toThrow("Cancelled by caller");
    controller.abort(new Error("Cancelled by caller"));
    await rejection;
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not start downloading after the caller has cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      downloadImageBuffer(
        "https://cdn.example/image.png",
        "image download failed",
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects malformed data URLs", async () => {
    await expect(
      downloadImageBuffer(
        "data:image/png;base64,not base64",
        "image download failed",
      ),
    ).rejects.toThrow("generated image data is invalid");
  });
});

it.each([
  { cause: { statusCode: "404" } },
  { response: { status: 404 } },
  new Error("upstream HTTP 404"),
  new Error("outer status=503", { cause: { response: { statusCode: "404" } } }),
])("recovers and explains deterministic HTTP 404 from %j", (error) => {
  expect(extractProviderErrorStatus(error)).toBe(404);
  expect(formatProviderHttpError("Gemini", error, "fixture")).toMatch(
    /HTTP 404.*不会扣费/,
  );
});

it("bounds cyclic causes and ignores non-HTTP numbers", () => {
  const error: { cause?: unknown; status: number; message: string } = {
    status: 404.1,
    message: "asset 404",
  };
  error.cause = error;
  expect(extractProviderErrorStatus(error)).toBeUndefined();
});
