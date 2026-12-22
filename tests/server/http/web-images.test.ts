import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "@zora/shared";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import type { ChatService } from "../../../apps/server/src/features/chat/chat-service.js";
import {
  RemoteDownloadError,
  downloadRemoteImageSafely,
} from "../../../apps/server/src/features/jobs/safe-image-download.js";
import { createUploadService } from "../../../apps/server/src/features/uploads/upload-service.js";
import { WebImageProxyRegistry } from "../../../apps/server/src/features/web-images/proxy-token-registry.js";
import { WebImagePersistService } from "../../../apps/server/src/features/web-images/web-image-persist-service.js";
import { WebImageProxyService } from "../../../apps/server/src/features/web-images/web-image-proxy-service.js";
import { registerWebImageRoutes } from "../../../apps/server/src/http/web-images.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";
import { ONE_PIXEL_PNG } from "../helpers/provider-fixtures.js";

type DownloadModule = {
  RemoteDownloadError: typeof RemoteDownloadError;
  downloadRemoteImageSafely: typeof downloadRemoteImageSafely;
};

vi.mock(
  "../../../apps/server/src/features/jobs/safe-image-download.js",
  async (importOriginal) => ({
    ...(await importOriginal<DownloadModule>()),
    downloadRemoteImageSafely: vi.fn(),
  }),
);

const user = {
  id: LOCAL_USER_ID,
  accessToken: "token",
  email: "user@test.example",
  userMetadata: {},
};
const imageUrl = "https://example.test/image.png";
const png = Buffer.from(ONE_PIXEL_PNG, "base64");
const listMessagePage = vi.fn<ChatService["listMessagePage"]>();

describe("web image routes", () => {
  let dataRoot: string;
  let app: ReturnType<typeof Fastify>;
  let registry: WebImageProxyRegistry;

  beforeEach(async () => {
    app = Fastify();
    dataRoot = await mkdtemp(join(tmpdir(), "zora-web-image-routes-"));
    const localStorageRoot = join(dataRoot, "storage");
    const client = createLocalClient({
      dataRoot,
      localStorageRoot,
      port: 12345,
    });
    const bootstrapped = await client.operation("bootstrap_local_viewer");
    expect(bootstrapped.error).toBeNull();
    const uploadService = createUploadService({
      createUserClient: () => client,
      localStorageRoot,
      localBaseUrl: "http://localhost:12345",
    });
    registry = new WebImageProxyRegistry();
    const service = new WebImageProxyService(registry);
    registerWebImageRoutes(app, {
      service,
      persistService: new WebImagePersistService(
        service,
        uploadService,
        LOCAL_WORKSPACE_ID,
      ),
      auth: {
        authenticate: async ({ headers }) => (headers["x-deny"] ? null : user),
      },
      chatService: { listMessagePage } as unknown as ChatService,
    });
    vi.mocked(downloadRemoteImageSafely).mockReset().mockResolvedValue(png);
    listMessagePage.mockReset();
  });

  afterEach(async () => {
    await app.close();
    closeSqlite(dataRoot);
    await rm(dataRoot, { recursive: true, force: true });
  });

  it("serves raster only with private caching and supports conditional GET", async () => {
    const token = registry.register({ imageUrl });
    const url = `/api/web-images/proxy?token=${token}`;
    const response = await app.inject({ url });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(png);
    expect(response.headers).toMatchObject({
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, max-age=3600",
    });
    expect(
      (
        await app.inject({
          url,
          headers: { "if-none-match": String(response.headers.etag) },
        })
      ).statusCode,
    ).toBe(304);
    expect(
      (await app.inject({ url, headers: { "x-deny": "1" } })).statusCode,
    ).toBe(401);
    expect(downloadRemoteImageSafely).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid parameters and tokens before any downloading", async () => {
    const route = "/api/web-images/proxy";
    const token = registry.register({ imageUrl });
    for (const url of [
      route,
      `${route}?token=${token}&variant=alien`,
      `${route}?token=${token}&url=test`,
    ]) {
      expect((await app.inject({ url })).statusCode).toBe(400);
    }
    const forged = `${"A".repeat(22)}.${"A".repeat(22)}`;
    expect(
      (await app.inject({ url: `${route}?token=${forged}` })).statusCode,
    ).toBe(403);
    const expired = registry.register({ imageUrl, expiresAt: Date.now() - 1 });
    expect(
      (await app.inject({ url: `${route}?token=${expired}` })).statusCode,
    ).toBe(410);
    expect(downloadRemoteImageSafely).not.toHaveBeenCalled();
  });

  it.each([
    ["download_blocked_address", 502],
    ["download_total_timeout", 504],
    ["download_too_large", 413],
  ] as const)("maps %s to HTTP %s", async (code, status) => {
    vi.mocked(downloadRemoteImageSafely).mockRejectedValueOnce(
      new RemoteDownloadError(code, "fixture"),
    );
    expect(
      (
        await app.inject({
          url: `/api/web-images/proxy?token=${registry.register({ imageUrl })}`,
        })
      ).statusCode,
    ).toBe(status);
  });

  it("carries the thumbnail fallback marker on GET, HEAD, conditional GET and persistence", async () => {
    vi.mocked(downloadRemoteImageSafely).mockImplementation(async (url) => {
      if (url === imageUrl)
        throw new RemoteDownloadError("download_http_error", "denied", {
          statusCode: 403,
        });
      return png;
    });
    const token = registry.register({
      imageUrl,
      thumbnailUrl: "https://example.test/thumb.png",
    });
    const url = `/api/web-images/proxy?token=${token}&variant=full`;
    const get = await app.inject({ url });
    expect(get.statusCode).toBe(200);
    const etag = String(get.headers.etag);
    const head = await app.inject({ method: "HEAD", url });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe("");
    const cached = await app.inject({
      url,
      headers: { "if-none-match": etag },
    });
    expect(cached.statusCode).toBe(304);
    for (const response of [get, head, cached]) {
      expect(response.headers["x-zora-image-fallback"]).toBe("thumbnail");
      expect(response.headers["access-control-expose-headers"]).toBe(
        "X-Zora-Image-Fallback",
      );
    }
    const saved = await app.inject({
      method: "POST",
      url: "/api/web-images/persist",
      payload: { proxyToken: token },
    });
    expect(saved.statusCode).toBe(201);
    expect(saved.json()).toMatchObject({
      fallback: "thumbnail",
      width: 1,
      height: 1,
    });
  });

  it.each([
    "download_total_timeout",
    "download_headers_timeout",
    "download_idle_timeout",
    "download_stream_reset",
  ] as const)("uses an independent thumbnail budget after %s", async (code) => {
    let elapsed = 0;
    const clock = vi
      .spyOn(performance, "now")
      .mockImplementation(() => elapsed);
    const thumb = "https://example.test/thumb.png";
    const token = registry.register({ imageUrl, thumbnailUrl: thumb });
    vi.mocked(downloadRemoteImageSafely).mockImplementation(
      async (url, options) => {
        if (url === imageUrl) {
          if (code === "download_total_timeout") elapsed += 16_000;
          throw new RemoteDownloadError(code, "fixture");
        }
        expect(url).toBe(thumb);
        expect(options.totalTimeoutMs).toBeGreaterThan(0);
        return png;
      },
    );
    try {
      const response = await app.inject({
        url: `/api/web-images/proxy?token=${token}&variant=full`,
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["x-zora-image-fallback"]).toBe("thumbnail");
    } finally {
      clock.mockRestore();
    }
  });

  it("returns the upload validation error for a mismatched canvas and project", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/web-images/persist",
      payload: {
        proxyToken: registry.register({ imageUrl }),
        projectId: "fixture-project",
        canvasId: "fixture-unrelated-canvas",
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({
      code: "upload_failed",
      message: "Canvas does not belong to the selected project.",
    });
  });

  it("persists an actual raster in isolated storage and deduplicates by SHA-256", async () => {
    const persist = (token: string) =>
      app.inject({
        method: "POST",
        url: "/api/web-images/persist",
        payload: { proxyToken: token },
      });
    expect((await persist("forged")).statusCode).toBe(403);
    const first = await persist(registry.register({ imageUrl }));
    const second = await persist(
      registry.register({ imageUrl: `${imageUrl}?copy=1` }),
    );
    expect(first.statusCode, first.body).toBe(201);
    expect(second.statusCode, second.body).toBe(201);
    expect(first.json()).toMatchObject({
      width: 1,
      height: 1,
      mimeType: "image/png",
    });
    expect(first.json().asset.id).toBe(second.json().asset.id);
    vi.mocked(downloadRemoteImageSafely).mockResolvedValue(
      Buffer.from("<svg/>"),
    );
    const badToken = registry.register({ imageUrl: `${imageUrl}?svg=1` });
    expect((await persist(badToken)).statusCode).toBe(415);
    expect(
      (await app.inject({ url: `/api/web-images/proxy?token=${badToken}` }))
        .statusCode,
    ).toBe(415);
  });

  it("refreshes only matching persisted agent tool outputs from an authorized message", async () => {
    const messageId = "reply-fixture";
    const image = {
      id: "frame",
      title: "Reference",
      imageUrl,
      proxyToken: "old",
    };
    listMessagePage.mockResolvedValue({
      messages: [
        {
          id: messageId,
          role: "assistant",
          contentBlocks: [
            {
              type: "tool",
              status: "completed",
              toolName: "image_search",
              toolCallId: "call",
              output: { query: "chair", summary: "Reference", images: [image] },
            },
            {
              type: "tool",
              status: "completed",
              toolName: "unrelated",
              toolCallId: "call",
              output: { images: [{ ...image, id: "other" }] },
            },
          ],
        },
      ],
    } as unknown as Awaited<ReturnType<ChatService["listMessagePage"]>>);
    const response = await app.inject({
      method: "POST",
      url: "/api/web-images/refresh-tokens",
      payload: { sessionId: "session", messageId, toolCallId: "call" },
    });
    expect(response.statusCode).toBe(200);
    expect(listMessagePage).toHaveBeenCalledWith(user, "session", {
      limit: 1,
      messageId,
    });
    const tokens = response.json().tokens;
    expect(Object.keys(tokens)).toEqual(["frame"]);
    expect(registry.resolve(tokens.frame)).toMatchObject({
      status: "ok",
      value: { imageUrl },
    });
  });
});
