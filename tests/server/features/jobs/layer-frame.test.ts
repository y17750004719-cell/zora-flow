import type { LookupAddress, LookupAllOptions } from "node:dns";
import { lookup } from "node:dns/promises";
import { get as httpsGet } from "node:https";
import { PassThrough, Readable, addAbortSignal } from "node:stream";
import { ZhenzhenImageProvider } from "@zora/addon-zhenzhen/server/image-adapter";
import {
  type LayerFrameItem,
  computeLayerCompositionSignature,
  imageToolModelBindingFor,
} from "@zora/shared";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import {
  executeLayerDecompositionJob,
  finalizeLayerDecompositionJob,
  normalizeDecomposedLayer,
  readLayerDecompositionCanvasMetadata,
} from "../../../../apps/server/src/features/jobs/layer-decomposition.js";
import { compositeLayerFrame } from "../../../../apps/server/src/features/jobs/layer-frame-composite.js";
import { parseDecomposedLayersResponse } from "../../../../apps/server/src/generation/providers/layer-decomposition.js";
import {
  getAvailableImageModels,
  registerImageProvider,
} from "../../../../apps/server/src/generation/providers/registry.js";

vi.mock("node:dns/promises", async (importOriginal) => {
  const dns = await importOriginal<typeof import("node:dns/promises")>();
  return { ...dns, lookup: vi.fn(dns.lookup) };
});

vi.mock("node:https", async (importOriginal) => {
  const https = await importOriginal<typeof import("node:https")>();
  return { ...https, get: vi.fn(https.get) };
});

const assetId = "4927d2e5-639e-421a-8cee-76d90305e373";
const layer: LayerFrameItem = {
  id: "one",
  assetId,
  name: "One",
  x: -1,
  y: 1,
  width: 2,
  height: 2,
  naturalWidth: 2,
  naturalHeight: 2,
  zIndex: 0,
  visible: true,
  locked: false,
};
const png = (width: number, height: number, color: string) =>
  sharp({ create: { width, height, channels: 4, background: color } })
    .png()
    .toBuffer();

describe("layer frame compositing", () => {
  it("clips out-of-bounds layers and renders the top layer in canvas pixels", async () => {
    const foregroundId = "97541d3f-2642-4b70-b612-9c76ea981df1";
    const input = {
      canvasWidth: 3,
      canvasHeight: 3,
      layers: [layer, { ...layer, assetId: foregroundId, y: 2, zIndex: 1 }],
    };
    const write = vi.fn(async (_: Buffer) => assetId);
    const read = (id: string) =>
      png(2, 2, id === foregroundId ? "#0000ffff" : "#ff0000ff");
    const composite = vi.spyOn(sharp.prototype, "composite");
    const result = await compositeLayerFrame({ read, write }, input).finally(
      () => {
        try {
          expect(composite).toHaveBeenCalledExactlyOnceWith([
            expect.objectContaining({ left: 0, top: 1 }),
            expect.objectContaining({ left: 0, top: 2 }),
          ]);
        } finally {
          composite.mockRestore();
        }
      },
    );
    expect(result).toEqual({
      assetId,
      width: 3,
      height: 3,
      mimeType: "image/png",
      signature: computeLayerCompositionSignature(input),
    });
    expect(write).toHaveBeenCalledOnce();
    const output = write.mock.calls[0]?.[0];
    expect(output).toBeDefined();
    const { data, info } = await sharp(output)
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([3, 3]);
    expect([...data.subarray(12, 16)]).toEqual([255, 0, 0, 255]);
    expect([...data.subarray(24, 28)]).toEqual([0, 0, 255, 255]);
    expect(data[7]).toBe(0);
  });

  it("rejects all-hidden frames without reading any images", async () => {
    const read = vi.fn();
    await expect(
      compositeLayerFrame(
        { read, write: vi.fn() },
        {
          canvasWidth: 3,
          canvasHeight: 3,
          layers: [{ ...layer, visible: false }],
        },
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: "no_visible_layers" });
    expect(read).not.toHaveBeenCalled();
  });

  it("passes through an asset authorization error even when the layer is outside", async () => {
    const denied = Object.assign(new Error("forbidden"), { statusCode: 403 });
    await expect(
      compositeLayerFrame(
        { read: vi.fn().mockRejectedValue(denied), write: vi.fn() },
        {
          canvasWidth: 3,
          canvasHeight: 3,
          layers: [{ ...layer, x: 200 }],
        },
      ),
    ).rejects.toBe(denied);
  });
});

describe("normalizing decomposed images", () => {
  const raw = {
    zIndex: 0,
    url: undefined,
    name: undefined,
    description: undefined,
    b64Json: undefined,
    boundingBox: undefined,
    size: undefined,
    outputFormat: undefined,
  };

  it("offers the dedicated ZHENZHEN model only to image-tool bindings", () => {
    const name = "ZHENZHEN/z-image";
    const model = "zhenzhen-image-nb-3-layer-decomposition";
    const id = `${name}:${model}`;
    registerImageProvider(
      new ZhenzhenImageProvider("fixture", {
        name,
        models: [
          {
            id,
            model,
            displayName: model,
            description: "",
            providerId: "ZHENZHEN",
            connectionId: "z-image",
            protocol: "openai-image",
          },
        ],
      }),
    );
    expect(getAvailableImageModels()).not.toContainEqual(
      expect.objectContaining({ id }),
    );
    const tool = getAvailableImageModels(true).find((entry) => entry.id === id);
    expect(tool && imageToolModelBindingFor(tool, "decompose")).toEqual({
      connectionId: name,
      modelId: model,
    });
  });

  it("uses the returned canvas dimensions for smaller recovered aligned layers", async () => {
    const source = await sharp(await png(12, 16, "#336699ff"))
      .withMetadata({ orientation: 6 })
      .png()
      .toBuffer();
    const background = await png(8, 6, "#336699ff");
    const foreground = await sharp(await png(8, 6, "#00000000"))
      .composite([{ input: await png(2, 3, "#ff0000ff"), left: 3, top: 1 }])
      .png()
      .toBuffer();
    const written = new Map<string, Buffer>();
    const assets = {
      read: async (id: string) => written.get(id) ?? source,
      write: vi.fn(async (buffer: Buffer) => {
        const id = crypto.randomUUID();
        written.set(id, buffer);
        return id;
      }),
    };
    const dimensions = await readLayerDecompositionCanvasMetadata(
      assets,
      assetId,
    );
    expect(dimensions).toEqual({ canvasWidth: 16, canvasHeight: 12 });
    expect(assets.write).not.toHaveBeenCalled();
    const result = await finalizeLayerDecompositionJob(
      assets,
      assetId,
      dimensions,
      [
        { ...raw, b64Json: background.toString("base64") },
        { ...raw, zIndex: 5, b64Json: foreground.toString("base64") },
      ],
    );
    expect(result).toMatchObject({
      canvasWidth: 8,
      canvasHeight: 6,
      layers: [
        { name: "背景层", x: 0, y: 0, width: 8, height: 6, zIndex: 0 },
        { name: "图层 1", x: 3, y: 1, width: 2, height: 3, zIndex: 1 },
      ],
    });
    expect(assets.write).toHaveBeenCalledTimes(3);
    expect(written.has(result.composite_asset_id)).toBe(true);
  });

  it.each([
    {
      aspectRatio: "1:1",
      layerWidth: 100,
      layerHeight: 100,
      width: 100,
      height: 100,
    },
    {
      aspectRatio: "auto",
      layerWidth: 2048,
      layerHeight: 1024,
      width: 2048,
      height: 1024,
    },
    {
      aspectRatio: "auto",
      layerWidth: 5120,
      layerHeight: 640,
      width: 4096,
      height: 512,
    },
  ])(
    "aligns an unboxed $layerWidth x $layerHeight result with $aspectRatio framing",
    async ({ aspectRatio, layerWidth, layerHeight, width, height }) => {
      const buffer = await png(layerWidth, layerHeight, "red");
      const write = vi.fn(async (_buffer: Buffer) => assetId);
      const result = await finalizeLayerDecompositionJob(
        { read: async () => buffer, write },
        assetId,
        { canvasWidth: 101, canvasHeight: 100, aspectRatio },
        [{ ...raw, b64Json: buffer.toString("base64") }],
      );
      expect(result).toMatchObject({
        canvasWidth: width,
        canvasHeight: height,
        layers: [{ x: 0, y: 0, width, height }],
      });
      expect(await sharp(write.mock.lastCall?.[0]).metadata()).toMatchObject({
        width,
        height,
      });
    },
  );
  it.each([
    {
      alpha: "ff",
      orientation: 6,
      mime: "jpeg",
      width: 40,
      height: 2560,
      modelWidth: 32,
      modelHeight: 2048,
    },
    {
      alpha: "80",
      orientation: 1,
      mime: "png",
      width: 2560,
      height: 40,
      modelWidth: 2048,
      modelHeight: 32,
    },
  ])(
    "sends $mime at model resolution and keeps the original canvas and placement",
    async ({
      alpha,
      orientation,
      mime,
      width,
      height,
      modelWidth,
      modelHeight,
    }) => {
      // A fully opaque RGBA fixture must take the JPEG path even with an alpha channel.
      const source = await sharp(await png(2560, 40, `#336699${alpha}`))
        .withMetadata({ orientation })
        .png()
        .toBuffer();
      const layerImage = await png(modelWidth / 2, modelHeight / 2, "red");
      const written = new Map<string, Buffer>();
      const result = await executeLayerDecompositionJob(
        {
          read: async (id) => written.get(id) ?? source,
          write: async (buffer) => {
            const id = crypto.randomUUID();
            written.set(id, buffer);
            return id;
          },
        },
        assetId,
        async (image) => {
          const prefix = `data:image/${mime};base64,`;
          expect(image.startsWith(prefix)).toBe(true);
          const encoded = sharp(
            Buffer.from(image.slice(prefix.length), "base64"),
          );
          expect(await encoded.metadata()).toMatchObject({
            format: mime,
            width: modelWidth,
            height: modelHeight,
            hasAlpha: mime === "png",
          });
          if (mime === "png") {
            const channel = await encoded
              .extractChannel("alpha")
              .raw()
              .toBuffer();
            expect(channel[0]).toBe(128);
          }
          return [
            {
              ...raw,
              b64Json: layerImage.toString("base64"),
              boundingBox: {
                absolute: [0, 0, modelWidth / 2, modelHeight / 2],
              },
            },
          ];
        },
      );
      expect(result).toMatchObject({
        canvasWidth: width,
        canvasHeight: height,
        layers: [{ x: 0, y: 0, width: width / 2, height: height / 2 }],
      });
    },
  );

  it("does not enlarge small transparent input", async () => {
    const source = await png(16, 8, "#33669980");
    const submit = vi.fn(async (image: string) => {
      expect(image.startsWith("data:image/png;base64,")).toBe(true);
      const meta = await sharp(
        Buffer.from(image.split(",")[1] ?? "", "base64"),
      ).metadata();
      expect(meta).toMatchObject({ width: 16, height: 8 });
      return [];
    });
    await expect(
      executeLayerDecompositionJob(
        { read: async () => source, write: async () => assetId },
        assetId,
        submit,
      ),
    ).rejects.toThrow("模型未返回可见图层");
    expect(submit).toHaveBeenCalledOnce();
  });

  it("crops alpha and maps provider resolution to original coordinates", async () => {
    const full = await sharp(await png(8, 6, "#00000000"))
      .composite([{ input: await png(2, 3, "#ff0000ff"), left: 3, top: 1 }])
      .png()
      .toBuffer();
    const result = await normalizeDecomposedLayer(full, raw, 16, 12);
    expect(result).toMatchObject({
      width: 2,
      height: 3,
      box: { left: 6, top: 2, width: 4, height: 6 },
    });
    const meta = await sharp(result?.buffer).metadata();
    expect(meta).toMatchObject({
      format: "png",
      hasAlpha: true,
      width: 2,
      height: 3,
    });
  });

  it("treats integer normalized endpoints as the entire canvas", async () => {
    const responseLayer = { b64_json: "AAAA", bounding_box: [0, 0, 1, 1] };
    const [parsed] = parseDecomposedLayersResponse(
      { data: [responseLayer, responseLayer] },
      "test",
    );
    if (!parsed) throw new Error("Missing parsed layer");
    expect(parsed.boundingBox).toEqual({ normalized: [0, 0, 1, 1] });
    await expect(
      normalizeDecomposedLayer(await png(12, 8, "red"), parsed, 12, 8),
    ).resolves.toMatchObject({ width: 12, height: 8 });
  });

  it("crops a compressed full canvas even when its dimensions match the original-space box", async () => {
    const full = await sharp(await png(2048, 1024, "#00000000"))
      .composite([
        { input: await png(1024, 512, "#ff0000ff"), left: 512, top: 256 },
      ])
      .png()
      .toBuffer();
    const result = await normalizeDecomposedLayer(
      full,
      { ...raw, boundingBox: { normalized: [0.25, 0.25, 0.75, 0.75] } },
      4096,
      2048,
    );
    expect(result?.box).toEqual({
      left: 1024,
      top: 512,
      width: 2048,
      height: 1024,
    });
    expect(await sharp(result?.buffer).metadata()).toMatchObject({
      width: 1024,
      height: 512,
    });
  });

  it("sorts relay layers and preserves a high-resolution crop at its canvas bounds", async () => {
    const layers = parseDecomposedLayersResponse(
      {
        data: [
          {
            url: "https://cdn.example.test/foreground.png",
            zindex: 2,
            outputType: "png",
            boundingBox: {
              absolute: [1478, 585, 2024, 1125],
              normalized: [589, 350, 807, 673],
            },
          },
          {
            url: "https://cdn.example.test/background.png",
            z_index: 0,
            zindex: 3,
            output_format: "png",
            outputType: "webp",
            bounding_box: { normalized: [0, 0, 1000, 1000] },
            boundingBox: { normalized: [0.2, 0.2, 0.8, 0.8] },
          },
        ],
      },
      "test",
    );
    expect(layers).toMatchObject([
      {
        zIndex: 0,
        outputFormat: "png",
        boundingBox: { normalized: [0, 0, 1, 1] },
      },
      {
        zIndex: 2,
        outputFormat: "png",
        boundingBox: {
          absolute: [1478, 585, 2024, 1125],
          normalized: [0.589, 0.35, 0.807, 0.673],
        },
      },
    ]);
    const foreground = layers[1];
    if (!foreground) throw new Error("Missing foreground layer");
    const result = await normalizeDecomposedLayer(
      await png(2057, 2038, "red"),
      foreground,
      2496,
      1664,
    );
    expect(result).toMatchObject({ width: 2057, height: 2038 });
    expect(Object.values(result?.box ?? {}).map(Math.round)).toEqual([
      1470, 582, 544, 537,
    ]);
  });

  it.each([
    [-5, 0, 500, 500],
    [0, 0, 1200, 800],
    [0.5, 0, 0.5, 1],
    [0, 0.6, 1, 0.5],
    [0, "invalid", 1, 1],
  ])(
    "falls back when normalized bounds are invalid (%s, %s, %s, %s)",
    async (...normalized) => {
      const [withAbsolute, withoutAbsolute] = parseDecomposedLayersResponse(
        {
          data: [
            {
              b64_json: "AAAA",
              bounding_box: { normalized, absolute: [2, 3, 6, 7] },
            },
            { b64_json: "AAAA", bounding_box: { normalized } },
          ],
        },
        "test",
      );
      if (!withAbsolute || !withoutAbsolute)
        throw new Error("Missing parsed layers");
      const pixels = await png(4, 4, "red");
      expect(withAbsolute.boundingBox?.normalized).toBeUndefined();
      await expect(
        normalizeDecomposedLayer(pixels, withAbsolute, 10, 10),
      ).resolves.toMatchObject({
        box: { left: 2, top: 3, width: 4, height: 4 },
      });
      await expect(
        normalizeDecomposedLayer(pixels, withoutAbsolute, 10, 10),
      ).resolves.toMatchObject({
        box: { left: 0, top: 0, width: 10, height: 10 },
      });
    },
  );

  it("preserves a scaled cropped image with the same aspect ratio as the canvas", async () => {
    const boundingBox = {
      absolute: [20, 20, 60, 60] as [number, number, number, number],
    };
    const input = await png(24, 24, "red");
    await expect(
      normalizeDecomposedLayer(input, { ...raw, boundingBox }, 100, 100),
    ).resolves.toMatchObject({
      width: 24,
      height: 24,
      box: { left: 20, top: 20, width: 40, height: 40 },
    });
  });

  it("clamps a fractional box at the bottom-right edge to one pixel", async () => {
    const boundingBox = {
      absolute: [99.99, 99.99, 100.01, 100.01] as [
        number,
        number,
        number,
        number,
      ],
    };
    await expect(
      normalizeDecomposedLayer(
        await png(10, 7, "red"),
        { ...raw, boundingBox },
        100,
        100,
      ),
    ).resolves.toMatchObject({ width: 1, height: 1 });
  });

  it("uses EXIF-oriented pixels and dimensions", async () => {
    const input = await sharp(await png(4, 2, "red"))
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const result = await normalizeDecomposedLayer(input, raw, 2, 4);
    expect(result).toMatchObject({
      width: 2,
      height: 4,
      box: { width: 2, height: 4 },
    });
    expect(await sharp(result?.buffer).metadata()).toMatchObject({
      width: 2,
      height: 4,
    });
  });

  it("skips transparent layers and rejects non-image bytes", async () => {
    await expect(
      normalizeDecomposedLayer(await png(2, 2, "#00000000"), raw, 2, 2),
    ).resolves.toBeUndefined();
    await expect(
      normalizeDecomposedLayer(Buffer.from("not an image"), raw, 2, 2),
    ).rejects.toThrow("非图片");
  });

  it("aborts the ongoing layer download body and leaves the asset unwritten", async () => {
    const controller = new AbortController();
    const canceled = new Error("layer job canceled");
    const lookupAll: (
      host: string,
      options: LookupAllOptions,
    ) => Promise<LookupAddress[]> = lookup;
    vi.mocked(lookupAll).mockResolvedValueOnce([
      { address: "93.184.216.34", family: 4 },
    ]);
    const response = Object.assign(new PassThrough(), {
      statusCode: 200,
      headers: {},
    });
    vi.mocked(httpsGet).mockImplementationOnce((...args: unknown[]) => {
      const [, { signal }, callback] = args as [
        URL,
        { signal: AbortSignal },
        (stream: PassThrough) => void,
      ];
      expect(signal).not.toBe(controller.signal);
      addAbortSignal(signal, response);
      callback(response);
      response.write(Buffer.from("partial layer"));
      queueMicrotask(() => controller.abort(canceled));
      return { on: vi.fn() } as unknown as ReturnType<typeof httpsGet>;
    });
    const assets = { read: vi.fn(), write: vi.fn() };
    await expect(
      finalizeLayerDecompositionJob(
        assets,
        assetId,
        { canvasWidth: 16, canvasHeight: 16 },
        [{ ...raw, url: "https://cdn.example.test/image.png" }],
        controller.signal,
      ),
    ).rejects.toThrow("layer job canceled");
    expect(response.destroyed).toBe(true);
    expect(assets.write).not.toHaveBeenCalled();
  });
});

it("refuses private layer URLs before connecting", async () => {
  const { downloadLayerImage } = await import(
    "../../../../apps/server/src/features/jobs/layer-image-download.js"
  );
  await expect(
    downloadLayerImage("http://127.0.0.1:3000/image"),
  ).rejects.toThrow("不可访问");
  await expect(
    downloadLayerImage("http://[::ffff:127.0.0.1]/image"),
  ).rejects.toThrow("不可访问");
  await expect(downloadLayerImage("http://198.18.0.54/image")).rejects.toThrow(
    "不可访问",
  );
});

it("rejects mixed public and private DNS results before connecting", async () => {
  const { downloadLayerImage } = await import(
    "../../../../apps/server/src/features/jobs/layer-image-download.js"
  );
  const lookupAll: (
    host: string,
    options: LookupAllOptions,
  ) => Promise<LookupAddress[]> = lookup;
  vi.mocked(lookupAll).mockResolvedValueOnce([
    { address: "93.184.216.34", family: 4 },
    { address: "127.0.0.1", family: 4 },
  ]);
  const calls = vi.mocked(httpsGet).mock.calls.length;
  await expect(
    downloadLayerImage("https://cdn.example.test/image.png"),
  ).rejects.toThrow("不可访问");
  expect(httpsGet).toHaveBeenCalledTimes(calls);
});

it.each([
  [undefined, ["198.51.100.1", "203.0.113.5"]],
  ["http://proxy.example.test:8080", ["198.51.100.1"]],
] as const)(
  "rejects reserved DNS results before direct or proxied requests (%s, %j)",
  async (proxy, addresses) => {
    const { downloadLayerImage } = await import(
      "../../../../apps/server/src/features/jobs/layer-image-download.js"
    );
    const lookupAll: (
      host: string,
      options: LookupAllOptions,
    ) => Promise<LookupAddress[]> = lookup;
    try {
      vi.stubEnv("GLOBAL_AGENT_HTTP_PROXY", proxy);
      vi.mocked(lookupAll).mockResolvedValueOnce(
        addresses.map((address) => ({ address, family: 4 })),
      );
      const requests = vi.mocked(httpsGet).mock.calls.length;
      await expect(
        downloadLayerImage("https://cdn.example.test/image.png"),
      ).rejects.toThrow("不可访问");
      await expect(
        downloadLayerImage("http://198.18.0.54/image.png"),
      ).rejects.toMatchObject({ code: "download_blocked_address" });
      expect(httpsGet).toHaveBeenCalledTimes(requests);
    } finally {
      vi.unstubAllEnvs();
      vi.mocked(lookupAll).mockReset();
    }
  },
);

it("pins public DNS results before a direct asset request", async () => {
  const { downloadLayerImage } = await import(
    "../../../../apps/server/src/features/jobs/layer-image-download.js"
  );
  const lookupAll: (
    host: string,
    options: LookupAllOptions,
  ) => Promise<LookupAddress[]> = lookup;
  vi.mocked(lookupAll).mockResolvedValueOnce([
    { address: "93.184.216.34", family: 4 },
    { address: "8.8.8.8", family: 4 },
  ]);
  const bytes = Buffer.from("image bytes");
  const get = vi
    .mocked(httpsGet)
    .mockImplementationOnce((...args: unknown[]) => {
      const [, options, callback] = args as [
        URL,
        {
          agent?: false;
          lookup: (
            host: string,
            options: object,
            cb: ReturnType<typeof vi.fn>,
          ) => void;
        },
        (response: Readable) => void,
      ];
      expect(options.agent).toBe(false);
      const resolved = vi.fn();
      options.lookup("cdn.example.test", {}, resolved);
      expect(resolved).toHaveBeenCalledWith(null, "93.184.216.34", 4);
      callback(
        Object.assign(Readable.from([bytes]), { statusCode: 200, headers: {} }),
      );
      return { on: vi.fn() } as unknown as ReturnType<typeof httpsGet>;
    });
  try {
    await expect(
      downloadLayerImage("https://cdn.example.test/image.png"),
    ).resolves.toEqual(bytes);
  } finally {
    get.mockReset();
    vi.mocked(lookupAll).mockReset();
  }
});

it("rejects invalid or credentialed layer download URLs", async () => {
  const { downloadLayerImage } = await import(
    "../../../../apps/server/src/features/jobs/layer-image-download.js"
  );
  await expect(downloadLayerImage("not a URL")).rejects.toThrow(TypeError);
  await expect(downloadLayerImage("file:///tmp/image.png")).rejects.toThrow(
    "地址无效",
  );
  await expect(
    downloadLayerImage("https://user:password@example.test/image.png"),
  ).rejects.toThrow("地址无效");
});
