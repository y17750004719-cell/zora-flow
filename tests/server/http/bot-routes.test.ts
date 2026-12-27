import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { BotStorageService } from "../../../apps/server/src/features/bot/bot-storage-service.js";
import { registerBotRoutes } from "../../../apps/server/src/http/bot.js";
import { createFastifyFixture } from "../helpers/fastify-fixture.js";

const fixture = createFastifyFixture();
const dirs: string[] = [];
afterEach(async () => {
  await fixture.close();
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
it("supports authenticated global memory, soul and snapshot recovery", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-bot-http-"));
  dirs.push(dir);
  const app = fixture.open();
  registerBotRoutes(app, {
    auth: {
      authenticate: async () => ({
        id: "user",
        accessToken: "local",
        email: "a@example.test",
        userMetadata: {},
      }),
    },
    storage: new BotStorageService(dir),
    createUserClient: (() => ({})) as never,
    viewerService: {
      ensureViewer: async () => ({ workspace: { id: "workspace" } }),
    } as never,
    settingsService: { updateWorkspaceSettings: async () => ({}) } as never,
  });
  const profile = await app.inject({ method: "GET", url: "/api/bot/profile" });
  expect(profile.statusCode).toBe(200);
  const added = await app.inject({
    method: "POST",
    url: "/api/bot/memory/items",
    payload: { scope: "global", category: "fact", content: "柔和色彩" },
  });
  expect(added.statusCode).toBe(201);
  const memory = await app.inject({ method: "GET", url: "/api/bot/memory" });
  expect(memory.json().global.items).toHaveLength(1);
  const before = (
    await app.inject({ method: "GET", url: "/api/bot/soul" })
  ).json();
  const changed = await app.inject({
    method: "PUT",
    url: "/api/bot/soul",
    payload: { content: "新的灵魂", expectedUpdatedAt: before.updatedAt },
  });
  expect(changed.statusCode).toBe(200);
  const conflict = await app.inject({
    method: "PUT",
    url: "/api/bot/soul",
    payload: { content: "冲突", expectedUpdatedAt: before.updatedAt },
  });
  expect(conflict.statusCode).toBe(409);
  const preview = await app.inject({
    method: "GET",
    url: `/api/bot/history/${changed.json().snapshotId}`,
  });
  expect(preview.statusCode).toBe(200);
  expect(preview.json().meta.id).toBe(changed.json().snapshotId);
  const restore = await app.inject({
    method: "POST",
    url: `/api/bot/history/${changed.json().snapshotId}/restore`,
  });
  expect(restore.statusCode).toBe(200);
  expect(
    (await app.inject({ method: "GET", url: "/api/bot/soul" })).json().content,
  ).toBe(before.content);
});
it("rejects unauthenticated requests", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-bot-http-"));
  dirs.push(dir);
  const app = fixture.open();
  registerBotRoutes(app, {
    auth: { authenticate: async () => null },
    storage: new BotStorageService(dir),
    createUserClient: (() => ({})) as never,
    viewerService: {} as never,
    settingsService: {} as never,
  });
  expect(
    (await app.inject({ method: "GET", url: "/api/bot/profile" })).statusCode,
  ).toBe(401);
});

it("manages project memory, topics, anchors and moves with workspace checks", async () => {
  const { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } = await import("@zora/shared");
  const { createLocalClient } = await import(
    "../../../apps/server/src/local-client.js"
  );
  const { closeSqlite } = await import(
    "../../../apps/server/src/database/sqlite-connection.js"
  );
  const dir = await mkdtemp(join(tmpdir(), "zora-bot-project-http-"));
  dirs.push(dir);
  const dataRoot = join(dir, "data");
  const client = createLocalClient({
    dataRoot,
    localStorageRoot: join(dir, "storage"),
    port: 1,
  });
  await client.operation("bootstrap_local_viewer");
  const created = await client.operation("create_project_with_canvas_local", {
    p_user_id: LOCAL_USER_ID,
    p_workspace_id: LOCAL_WORKSPACE_ID,
    p_name: "Bot test",
    p_slug: "bot-test",
    p_description: "",
    p_canvas_name: "Canvas",
  });
  if (created.error || !created.data) throw new Error("project fixture failed");
  const canvasId = (created.data as { canvas: { id: string } }).canvas.id;
  const asset = await client
    .from("asset_objects")
    .insert({
      workspace_id: LOCAL_WORKSPACE_ID,
      bucket: "project-assets",
      object_path: `${LOCAL_WORKSPACE_ID}/image.png`,
    })
    .select()
    .single();
  if (asset.error || !asset.data) throw new Error("asset fixture failed");
  const app = fixture.open();
  registerBotRoutes(app, {
    auth: {
      authenticate: async () => ({
        id: LOCAL_USER_ID,
        accessToken: "local",
        email: "a@example.test",
        userMetadata: {},
      }),
    },
    storage: new BotStorageService(dataRoot),
    createUserClient: () => client,
    viewerService: {
      ensureViewer: async () => ({ workspace: { id: LOCAL_WORKSPACE_ID } }),
    } as never,
    settingsService: {} as never,
  });
  try {
    const add = await app.inject({
      method: "POST",
      url: "/api/bot/memory/items",
      payload: {
        scope: "project",
        canvasId,
        category: "aesthetic",
        content: "项目配色",
      },
    });
    expect(add.statusCode).toBe(201);
    const id = add.json().item.id;
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/bot/memory/items/${id}`,
          payload: { scope: "project", canvasId, content: "暖灰配色" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/bot/memory/items/${id}/move`,
          payload: { fromScope: "project", toScope: "global", canvasId },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/bot/memory/items/${id}?scope=global`,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/api/bot/memory/topics/palette",
          payload: { content: "# 色板\n暖灰" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/bot/memory/topics/palette",
        })
      ).json().content,
    ).toContain("暖灰");
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: "/api/bot/memory/topics/palette",
        })
      ).statusCode,
    ).toBe(200);
    const anchor = await app.inject({
      method: "POST",
      url: `/api/bot/projects/${canvasId}/anchors`,
      payload: { assetRef: `asset:${asset.data.id}`, label: "参考图" },
    });
    expect(anchor.statusCode).toBe(201);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/bot/projects/${canvasId}/anchors`,
        })
      ).json().anchors[0],
    ).toMatchObject({
      exists: true,
      nodeAlive: false,
      previewUrl: `/api/uploads/${asset.data.id}/preview?size=256`,
    });
    const anchorId = anchor.json().anchor.id;
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/bot/projects/${canvasId}/anchors/${anchorId}`,
          payload: { roleNote: "主角" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/bot/projects/${canvasId}/anchors/${anchorId}`,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/bot/memory?canvasId=not-owned",
        })
      ).statusCode,
    ).toBe(404);
  } finally {
    closeSqlite(dataRoot);
  }
});

it("validates, serves and deletes custom avatar uploads", async () => {
  const multipart = createRequire(
    new URL("../../../apps/server/package.json", import.meta.url),
  )("@fastify/multipart");
  const { default: sharp } = await import("sharp");
  const dir = await mkdtemp(join(tmpdir(), "zora-bot-avatar-http-"));
  dirs.push(dir);
  const app = fixture.open();
  await app.register(multipart);
  registerBotRoutes(app, {
    auth: {
      authenticate: async () => ({
        id: "user",
        accessToken: "local",
        email: "a@example.test",
        userMetadata: {},
      }),
    },
    storage: new BotStorageService(dir),
    createUserClient: (() => ({})) as never,
    viewerService: {
      ensureViewer: async () => ({ workspace: { id: "workspace" } }),
    } as never,
    settingsService: {} as never,
  });
  const body = (image: Buffer) =>
    Buffer.concat([
      Buffer.from(
        '--boundary\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n',
      ),
      image,
      Buffer.from("\r\n--boundary--\r\n"),
    ]);
  const image = await sharp({
    create: { width: 4, height: 4, channels: 3, background: "#abcdef" },
  })
    .png()
    .toBuffer();
  const upload = await app.inject({
    method: "POST",
    url: "/api/bot/avatar",
    headers: { "content-type": "multipart/form-data; boundary=boundary" },
    payload: body(image),
  });
  expect(upload.statusCode).toBe(200);
  const view = await app.inject({
    method: "GET",
    url: upload.json().avatarUrl,
  });
  expect(view.headers["content-type"]).toContain("image/webp");
  expect(view.headers["x-content-type-options"]).toBe("nosniff");
  expect(
    (await app.inject({ method: "DELETE", url: "/api/bot/avatar" })).statusCode,
  ).toBe(200);
  const rejected = await app.inject({
    method: "POST",
    url: "/api/bot/avatar",
    headers: { "content-type": "multipart/form-data; boundary=boundary" },
    payload: body(Buffer.from("<svg/>")),
  });
  expect(rejected.statusCode).toBe(400);
  expect(rejected.json().error.code).toBe("invalid_avatar_type");
});
