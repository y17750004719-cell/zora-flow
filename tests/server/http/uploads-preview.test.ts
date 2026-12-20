import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { UploadServiceError } from "../../../apps/server/src/features/uploads/upload-service.js";
import { registerUploadRoutes } from "../../../apps/server/src/http/uploads.js";
import { detectImageMimeType } from "../../../apps/server/src/lib/file-validation.js";

it("identifies SVG after a BOM, XML declaration and long comment", async () => {
  const prefix = `\uFEFF<?xml version="1.0"?>\n<!--${"comment".repeat(300)}-->\n`;
  await expect(
    detectImageMimeType(Buffer.from(`${prefix}<svg/>`)),
  ).resolves.toBe("image/svg+xml");
  await expect(
    detectImageMimeType(Buffer.from(`${prefix}<html><svg/></html>`)),
  ).resolves.toBeNull();
});

it("authorizes previews even on cache hits and keeps original downloads intact", async () => {
  const buffer = await sharp({
    create: { width: 800, height: 400, channels: 4, background: "transparent" },
  })
    .png()
    .toBuffer();
  const large = await sharp({
    create: { width: 16384, height: 4096, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer();
  const overPixelLimit = await sharp({
    create: { width: 10000, height: 8001, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer();
  const root = await mkdtemp(join(tmpdir(), "zora-preview-test-"));
  await Promise.all([
    writeFile(join(root, "asset"), buffer),
    writeFile(join(root, "large"), large),
    writeFile(join(root, "over-pixel-limit"), overPixelLimit),
    writeFile(join(root, "svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>"),
    writeFile(join(root, "video"), "0123456789"),
  ]);
  const app = Fastify();
  const reads: { id: string; calls: unknown[][] }[] = [];
  const openAssetFile = vi.fn(async (user: { id: string }, id: string) => {
    if (user.id !== "owner" || id === "missing")
      throw new UploadServiceError("asset_not_found", "Asset not found", 404);
    const handle = await open(join(root, id), "r");
    reads.push({ id, calls: vi.spyOn(handle, "readFile").mock.calls });
    const mimeType =
      {
        svg: "image/svg+xml",
        large: "image/jpeg",
        "over-pixel-limit": "image/jpeg",
        video: "video/mp4",
      }[id] ?? "image/png";
    return {
      handle,
      mimeType,
      length: (await handle.stat()).size,
      version: id,
    };
  });
  await registerUploadRoutes(app, {
    auth: {
      authenticate: async ({ headers }) =>
        headers.authorization
          ? {
              id: headers.authorization,
              email: "test@example.com",
              userMetadata: {},
              accessToken: "test",
            }
          : null,
    },
    uploadService: {
      openAssetFile,
      getAssetUrl: vi.fn(),
      uploadFile: vi.fn(),
      deleteAsset: vi.fn(),
    },
    viewerService: { ensureViewer: vi.fn() },
  });
  const url = "/api/uploads/asset/preview?size=256";
  const headers = { authorization: "owner" };
  try {
    const [preview, concurrent] = await Promise.all([
      app.inject({ url, headers }),
      app.inject({ url, headers }),
    ]);
    expect(preview.statusCode).toBe(200);
    expect(preview.headers["content-type"]).toBe("image/webp");
    expect(concurrent.rawPayload.equals(preview.rawPayload)).toBe(true);
    expect(await sharp(preview.rawPayload).metadata()).toMatchObject({
      width: 256,
      height: 128,
      hasAlpha: true,
    });
    const cached = {
      ...headers,
      "if-none-match": String(preview.headers.etag),
    };
    expect((await app.inject({ url, headers: cached })).statusCode).toBe(304);
    expect(
      (await app.inject({ url, headers })).rawPayload.equals(
        preview.rawPayload,
      ),
    ).toBe(true);
    expect(reads.filter(({ calls }) => calls.length)).toEqual([
      { id: "asset", calls: [[]] },
    ]);
    expect(
      (
        await app.inject({
          url,
          headers: { ...cached, authorization: "other-user" },
        })
      ).statusCode,
    ).toBe(404);
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          url: "/api/uploads/missing/preview?size=768",
          headers,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          url: "/api/uploads/asset/preview?size=1024",
          headers,
        })
      ).statusCode,
    ).toBe(400);
    for (const [assetId, size, width] of [
      ["asset", 768, 768],
      ["asset", 2048, 800],
      ["large", 2048, 2048],
    ] as const) {
      const result = await app.inject({
        url: `/api/uploads/${assetId}/preview?size=${size}`,
        headers,
      });
      expect(result.statusCode).toBe(200);
      expect(result.headers["content-type"]).toBe("image/webp");
      expect(await sharp(result.rawPayload).metadata()).toMatchObject({
        width,
        height: assetId === "large" ? width / 4 : width / 2,
      });
    }
    const oversizedPreview = await app.inject({
      url: "/api/uploads/over-pixel-limit/preview?size=2048",
      headers,
    });
    expect(oversizedPreview.statusCode).toBe(200);
    expect(oversizedPreview.headers["content-type"]).toBe("image/jpeg");
    expect(
      oversizedPreview.headers["x-image-original-long-edge"],
    ).toBeUndefined();
    expect(oversizedPreview.rawPayload.equals(overPixelLimit)).toBe(true);
    const head = await app.inject({
      method: "HEAD",
      url: "/api/uploads/large/preview?size=2048",
      headers,
    });
    expect(head.headers["x-image-original-long-edge"]).toBe("16384");
    expect(head.headers["access-control-expose-headers"]).toBe(
      "X-Image-Original-Long-Edge",
    );
    expect(head.rawPayload.length).toBe(0);
    const original = await app.inject({
      url: "/api/uploads/asset/file?download=1",
      headers,
    });
    expect(original.headers["content-disposition"]).toBe(
      'attachment; filename="image.png"',
    );
    expect(original.rawPayload.equals(buffer)).toBe(true);
    const svg = await app.inject({
      url: "/api/uploads/svg/preview?size=768",
      headers,
    });
    expect(svg.headers["content-type"]).toContain("image/svg+xml");
    expect(svg.headers["content-security-policy"]).toContain(
      "default-src 'none'",
    );
    const svgFile = await app.inject({ url: "/api/uploads/svg/file", headers });
    expect(svgFile.rawPayload.equals(svg.rawPayload)).toBe(true);
    expect(svgFile.headers["content-security-policy"]).toContain(
      "img-src data:",
    );
    const svgDownload = await app.inject({
      url: "/api/uploads/svg/file?download=1",
      headers,
    });
    expect(svgDownload.headers["content-disposition"]).toBe(
      'attachment; filename="image.svg"',
    );
    const videoUrl = "/api/uploads/video/file";
    const headVideo = await app.inject({
      method: "HEAD",
      url: videoUrl,
      headers: { ...headers, range: "bytes=1-3" },
    });
    expect(headVideo.statusCode).toBe(200);
    expect(headVideo.headers).toMatchObject({
      "content-length": "10",
      "accept-ranges": "bytes",
    });
    expect(headVideo.rawPayload.length).toBe(0);
    for (const [range, body, contentRange] of [
      ["bytes=1-3", "123", "bytes 1-3/10"],
      ["bytes=7-", "789", "bytes 7-9/10"],
      ["bytes=-2", "89", "bytes 8-9/10"],
    ]) {
      const partial = await app.inject({
        url: videoUrl,
        headers: { ...headers, range, "if-range": '"video"' },
      });
      expect([
        partial.statusCode,
        partial.body,
        partial.headers["content-range"],
      ]).toEqual([206, body, contentRange]);
    }
    const unsatisfied = await app.inject({
      url: videoUrl,
      headers: { ...headers, range: "bytes=10-" },
    });
    expect([
      unsatisfied.statusCode,
      unsatisfied.headers["content-range"],
    ]).toEqual([416, "bytes */10"]);
    const replaced = await app.inject({
      url: videoUrl,
      headers: { ...headers, range: "bytes=1-3", "if-range": '"old"' },
    });
    expect([replaced.statusCode, replaced.body]).toEqual([200, "0123456789"]);
    const notModified = await app.inject({
      url: videoUrl,
      headers: { ...headers, range: "bytes=1-3", "if-none-match": 'W/"video"' },
    });
    expect(notModified.statusCode).toBe(304);
    expect(
      reads
        .filter(({ id }) => id === "video")
        .every(({ calls }) => !calls.length),
    ).toBe(true);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
