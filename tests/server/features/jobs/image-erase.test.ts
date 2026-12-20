import {
  ImageExpandInputError,
  buildExpandAssets,
  validateExpandAssets as validateSdkExpandAssets,
} from "@zora/addon-sdk/image-expand";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { loadServerEnv } from "../../../../apps/server/src/config/env.js";
import type { LocalClient } from "../../../../apps/server/src/database/user.js";
import {
  eraseProvider,
  prepareEraseAssets,
  prepareExpandAssets,
  readEraseAssets,
  validateExpandAssets,
} from "../../../../apps/server/src/features/jobs/image-erase.js";

const binding = {
  connectionId: "change2pro/image-openai",
  modelId: "gpt-image-2.6-flare",
};

it("rejects an undeclared model and the right model on the wrong protocol", () => {
  const modelId = "gpt-image-other";
  const env = loadServerEnv(
    {
      providerConnections: [
        {
          providerId: "change2pro",
          connectionId: "image-openai",
          protocol: "gemini",
          capabilities: ["image"],
          enabled: true,
          apiKey: "fixture",
          models: [binding.modelId, modelId],
          baseUrl: "https://relay.test",
        },
      ],
    },
    {},
  );
  expect(() => eraseProvider(env, { ...binding, modelId })).toThrow(
    "不支持该型号",
  );
  expect(() => eraseProvider(env, binding)).toThrow("不支持该型号");
});

it("rejects mismatched, empty and opaque masks", async () => {
  const png = (width: number, channels: 3 | 4, background: string) =>
    sharp({ create: { width, height: 2, channels, background } })
      .png()
      .toBuffer();
  const original = await png(2, 3, "blue");
  await expect(
    prepareEraseAssets(original, await png(1, 4, "#00000000")),
  ).rejects.toThrow("像素尺寸");
  await expect(
    prepareEraseAssets(original, await png(2, 3, "white")),
  ).rejects.toThrow("透明 PNG");
  await expect(
    prepareEraseAssets(original, await png(2, 4, "#00000000")),
  ).rejects.toThrow("部分区域");
  await expect(
    prepareEraseAssets(original, await png(2, 4, "#ffffffff")),
  ).rejects.toThrow("部分区域");
});

it("rejects source or mask metadata from another workspace or owner", async () => {
  const env = loadServerEnv({}, {});
  const asset = {
    workspace_id: "workspace",
    created_by: "owner",
    mime_type: "image/png",
    bucket: "project-assets",
    byte_size: 40,
    object_path: "never-read",
  };
  const request = {
    canvasId: "canvas",
    sourceNodeId: "node",
    imageAssetId: "original",
    selectionAssetId: "mask",
    binding,
    note: "",
    requestId: "request",
  };
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn(),
  };
  const client = { from: () => query } as unknown as LocalClient;
  for (const row of [
    { ...asset, workspace_id: "other" },
    { ...asset, created_by: "other" },
  ]) {
    query.single.mockResolvedValue({ data: row });
    await expect(
      readEraseAssets(client, env, request, {
        workspaceId: "workspace",
        userId: "owner",
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  }
});

it("assembles asymmetric expand pixels and the outside-only selection after EXIF orientation", async () => {
  const input = await sharp({
    create: { width: 24, height: 16, channels: 3, background: "blue" },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const region = await prepareExpandAssets(input, {
    left: 1,
    top: 2,
    right: 3,
    bottom: 1,
  });
  expect([region.width, region.height]).toEqual([20, 27]);
  const decode = (url: string) =>
    sharp(Buffer.from(url.split(",")[1] ?? "", "base64"))
      .raw()
      .toBuffer();
  const [clean, marked] = await Promise.all([
    decode(region.original),
    decode(region.marked),
  ]);
  for (let y = 0; y < 27; y++) {
    for (let x = 0; x < 20; x++) {
      const index = y * 20 + x;
      const offset = index * 4;
      const inside = y >= 2 && y < 26 && x >= 1 && x < 17;
      expect(region.selection[index]).toBe(inside ? 0 : 255);
      if (inside) {
        expect(clean[offset + 2]).toBeGreaterThan(240);
        expect(clean[offset]).toBeLessThan(8);
        expect(marked.subarray(offset, offset + 4)).toEqual(
          clean.subarray(offset, offset + 4),
        );
      } else {
        expect([...clean.subarray(offset, offset + 4)]).toEqual([
          255, 255, 255, 255,
        ]);
        expect(marked[offset + 1]).toBeCloseTo(97, -1);
      }
    }
  }
  await expect(
    validateExpandAssets(input, { left: 4095, top: 0, right: 0, bottom: 0 }),
  ).rejects.toMatchObject({
    statusCode: 400,
    message: expect.stringContaining("10:1"),
  });
  await expect(
    prepareExpandAssets(input, { left: 0, top: 0, right: 0, bottom: 0 }),
  ).rejects.toThrow("至少一边");
});

it.each([
  ["2k", 1152, 2048, 768, 640],
  ["4k", 2304, 4096, 1536, 1280],
] as const)(
  "fits a large 9:16 expand canvas and aligns the mask at %s",
  async (resolution, width, height, imageHeight, top) => {
    const input = await sharp({
      create: { width: 1664, height: 2496, channels: 3, background: "blue" },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const expand = { left: 0, top: 1387, right: 0, bottom: 1387 };
    await expect(
      validateExpandAssets(input, expand, resolution),
    ).resolves.toBeUndefined();
    const region = await prepareExpandAssets(input, expand, resolution);
    expect([region.width, region.height]).toEqual([width, height]);

    const expected = Buffer.alloc(width * height, 255);
    expected.fill(0, width * top, width * (top + imageHeight));
    expect(region.selection.equals(expected)).toBe(true);
    const { data, info } = await sharp(
      Buffer.from(region.original.split(",")[1] ?? "", "base64"),
    )
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width, height, channels: 4 });
    for (const y of [top - 1, top, top + imageHeight - 1, top + imageHeight]) {
      const offset = y * width * 4;
      expect(data[offset]).toBe(expected[y * width] === 255 ? 255 : 0);
      expect(data[offset + 2]).toBeGreaterThan(240);
    }
  },
);

it("keeps nonzero padding when rounding would exceed the edge budget", async () => {
  const input = await sharp({
    create: { width: 4096, height: 512, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();
  const region = await prepareExpandAssets(
    input,
    { left: 1, top: 0, right: 1, bottom: 0 },
    "2k",
  );
  expect([region.width, region.height]).toEqual([2048, 256]);
  expect([...region.selection.subarray(0, 2)]).toEqual([255, 0]);
  expect([...region.selection.subarray(2046, 2048)]).toEqual([0, 255]);
});

it("rejects padding above the per-side cap and compositions that shrink the source below 16px", async () => {
  const input = await sharp({
    create: { width: 120, height: 120, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();
  await expect(
    validateExpandAssets(input, {
      left: 16385,
      top: 0,
      right: 0,
      bottom: 0,
    }),
  ).rejects.toThrow("16384");
  const expand = { left: 16384, top: 16384, right: 0, bottom: 0 };
  await expect(validateExpandAssets(input, expand, "2k")).rejects.toThrow(
    "缩放后的原图每边至少需要 16 像素，请缩小扩展范围。",
  );
  await expect(
    validateExpandAssets(input, expand, "4k"),
  ).resolves.toBeUndefined();
});

it("rejects a 5000 × 5000 expand source before decoding its pixels", async () => {
  const input = await sharp({
    create: { width: 5000, height: 5000, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();
  const padding = { left: 16, top: 0, right: 0, bottom: 0 };
  await expect(validateSdkExpandAssets(input, padding)).rejects.toBeInstanceOf(
    ImageExpandInputError,
  );
  await expect(buildExpandAssets(input, padding)).rejects.toBeInstanceOf(
    ImageExpandInputError,
  );
  await expect(validateExpandAssets(input, padding)).rejects.toMatchObject({
    statusCode: 400,
    message: "扩图原图不能超过 2400 万像素。",
  });
});

it("reports that an expand source is already smaller than 16px", async () => {
  const input = await sharp({
    create: { width: 15, height: 20, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();
  await expect(
    validateExpandAssets(input, { left: 16, top: 0, right: 0, bottom: 0 }),
  ).rejects.toThrow("原图尺寸过小，每边至少需要 16 像素。");
});
