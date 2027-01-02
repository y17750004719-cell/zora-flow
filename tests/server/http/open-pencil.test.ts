import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  OPEN_PENCIL_FIG_MIME,
  PHOTOCRAFT_APP_ID,
  PHOTOCRAFT_EDITOR_VERSION,
  PHOTOCRAFT_MIME,
} from "@zora/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildApp } from "../../../apps/server/src/app.js";
import {
  FileDatabase,
  tableRows,
} from "../../../apps/server/src/database/file-store.js";
import { insertRecord } from "../../../apps/server/src/database/records.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { startOpenPencilStaticServer } from "../../../apps/server/src/features/editors/open-pencil-static-server.js";

const verificationScript = fileURLToPath(
  new URL(
    "../../../integrations/open-pencil/scripts/verify-bundle.mjs",
    import.meta.url,
  ),
);
const sourcePatch = new URL(
  "../../../integrations/open-pencil/patches/noto-sans-sc-offline.patch",
  import.meta.url,
);
let root: string;
const cleanup: Array<() => Promise<unknown>> = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zora-open-pencil-test-"));
});
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  closeSqlite(root);
  await rm(root, { recursive: true, force: true });
});

const digest = (value: string | Buffer) => ({
  bytes: Buffer.byteLength(value),
  sha256: createHash("sha256").update(value).digest("hex"),
});

const originalHtml =
  "<!doctype html><html><head><title>OpenPencil 测试</title></head></html>";
const themeRoute = "/_zora/themes/dark.css";
const themeLink = `<link rel="stylesheet" href="${themeRoute}">`;

async function writeBundle(indexHtml = originalHtml) {
  const inputs = {
    "index.html": indexHtml,
    "sw.js": "workbox.precaching.precacheAndRoute([]);",
    LICENSE: "test",
    "NotoSansSC-VF.ttf": "font",
    "NotoSansSC-OFL.txt": "test",
    "assets/module-abcdefgh.js": "export {};",
    "assets/test.wasm": "test wasm",
  };
  const dist = join(root, "dist");
  await mkdir(join(dist, "assets"), { recursive: true });
  await mkdir(join(root, "patches"));
  const patch = await readFile(sourcePatch);
  await writeFile(join(root, "patches", "noto-sans-sc-offline.patch"), patch);
  const files = Object.fromEntries(
    Object.entries(inputs).map(([key, content]) => [key, digest(content)]),
  );
  await Promise.all(
    Object.entries(inputs).map(([key, content]) =>
      writeFile(join(dist, key), content),
    ),
  );
  await writeFile(
    join(root, "version.json"),
    JSON.stringify({
      tag: "v0.19.0",
      embedVersion: "0.19.0",
      commit: "67542b8ea4c1311acab0dc5c2ff3a8d8a0c34294",
      patch: digest(patch),
      files,
    }),
  );
}

async function start(
  coi = false,
  port = 0,
  overrides: Partial<Parameters<typeof startOpenPencilStaticServer>[0]> = {},
) {
  const service = await startOpenPencilStaticServer({
    root,
    port,
    coi,
    warn: vi.fn(),
    ...overrides,
  });
  cleanup.push(service.close);
  return service;
}
function appWith(service: Awaited<ReturnType<typeof start>>) {
  const app = buildApp({
    openPencilStatus: service.status,
    env: { dataRoot: root, providerConnections: [] },
  });
  cleanup.push(() => app.close());
  return app;
}

it.each([false, true])(
  "serves the validated loopback bundle (COI %s)",
  async (coi) => {
    await writeBundle();
    const service = await start(coi);
    const app = appWith(service);
    const response = await app.inject("/api/editors/open-pencil/status");
    expect(response.json()).toMatchObject({
      available: true,
      version: "v0.19.0",
    });
    const origin = service.status.origin;
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const home = await fetch(`${origin}/`);
    expect(home.headers.get("cache-control")).toBe("no-store");
    expect(home.headers.get("set-cookie")).toBeNull();
    expect(home.headers.get("cross-origin-opener-policy")).toBe(
      coi ? "same-origin" : null,
    );
    expect(home.headers.get("cross-origin-embedder-policy")).toBe(
      coi ? "require-corp" : null,
    );
    expect(home.headers.get("cross-origin-resource-policy")).toBe(
      coi ? "cross-origin" : null,
    );
    await home.text();
    for (const [path, mime] of [
      ["assets/test.wasm", "application/wasm"],
      ["NotoSansSC-VF.ttf", "font/ttf"],
      ["assets/module-abcdefgh.js", "text/javascript; charset=utf-8"],
    ] as const) {
      const result = await fetch(`${origin}/${path}`, { method: "HEAD" });
      expect(result.headers.get("content-type")).toBe(mime);
      expect(result.headers.get("x-content-type-options")).toBe("nosniff");
      if (path.endsWith(".js"))
        expect(result.headers.get("cache-control")).toContain("immutable");
    }
    expect((await fetch(`${origin}/`, { method: "POST" })).status).toBe(405);
    const traversalStatus = await new Promise<number | undefined>(
      (resolve, reject) => {
        request(origin ?? "", { path: "/../version.json" }, (response) => {
          response.resume();
          resolve(response.statusCode);
        })
          .on("error", reject)
          .end();
      },
    );
    expect(traversalStatus).toBe(404);
    if (process.platform === "win32") {
      const escapedAssets = join(root, "escaped-assets");
      await mkdir(escapedAssets);
      // A matching name and size make realpath containment the deciding check.
      await writeFile(join(escapedAssets, "module-abcdefgh.js"), "1234567890");
      await rm(join(root, "dist", "assets"), { recursive: true });
      await symlink(escapedAssets, join(root, "dist", "assets"), "junction");
      expect((await fetch(`${origin}/assets/module-abcdefgh.js`)).status).toBe(
        404,
      );
    } else {
      await rm(join(root, "dist", "index.html"));
      await symlink(
        join(root, "version.json"),
        join(root, "dist", "index.html"),
      );
      expect((await fetch(`${origin}/`)).status).toBe(404);
    }
  },
);

it("replaces the upstream service worker and preserves HEAD and method semantics", async () => {
  await writeBundle();
  const service = await start();
  const url = `${service.status.origin}/sw.js`;
  const response = await fetch(url);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(
    "application/javascript; charset=utf-8",
  );
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("service-worker-allowed")).toBe("/");
  const script = await response.text();
  expect(script).toContain("self.skipWaiting()");
  expect(script).toContain("caches.delete");
  expect(script).toContain("registration.unregister()");
  expect(script).not.toContain("workbox");
  const head = await fetch(url, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-length")).toBe(
    String(Buffer.byteLength(script)),
  );
  expect(await head.text()).toBe("");
  expect((await fetch(url, { method: "POST" })).status).toBe(405);
});

it("serves the built-in dark stylesheet outside the bundle manifest", async () => {
  await writeBundle();
  const { status } = await start(true);
  const url = `${status.origin}${themeRoute}`;
  const get = await fetch(url);
  const head = await fetch(url, { method: "HEAD" });
  const css = await get.text();
  expect(css).toContain('html[data-theme="dark"]');
  expect(css).toContain("--color-canvas: #111111");
  for (const result of [get, head]) {
    expect(result.status).toBe(200);
    expect(result.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(result.headers.get("cache-control")).toBe("no-cache");
    expect(result.headers.get("content-length")).toBe(
      String(Buffer.byteLength(css)),
    );
    expect(result.headers.get("x-content-type-options")).toBe("nosniff");
    expect(result.headers.get("cross-origin-opener-policy")).toBe(
      "same-origin",
    );
    expect(result.headers.get("cross-origin-embedder-policy")).toBe(
      "require-corp",
    );
    expect(result.headers.get("cross-origin-resource-policy")).toBe(
      "cross-origin",
    );
  }
  expect(await head.text()).toBe("");
  const post = await fetch(url, { method: "POST" });
  expect(post.status).toBe(405);
  expect(post.headers.get("allow")).toBe("GET, HEAD");
});

it.each(["/", "/index.html"])(
  "opts in to theme injection at %s",
  async (path) => {
    await writeBundle();
    const { status } = await start();
    const url = `${status.origin}${path}`;
    for (const query of ["", "?zoraTheme=0", "?zoraTheme=../dark.css"]) {
      const standalone = await fetch(url + query);
      expect(standalone.headers.get("cache-control")).toBe("no-store");
      expect(await standalone.text()).toBe(originalHtml);
    }
    const embedded = `${url}?zoraTheme=1&zoraTheme=1`;
    const get = await fetch(embedded);
    const head = await fetch(embedded, { method: "HEAD" });
    const body = await get.text();
    expect(body).toBe(originalHtml.replace("</head>", `${themeLink}</head>`));
    for (const result of [get, head]) {
      expect(result.status).toBe(200);
      expect(result.headers.get("content-length")).toBe(
        String(Buffer.byteLength(body)),
      );
      expect(result.headers.get("cache-control")).toBe("no-store");
    }
    expect(await head.text()).toBe("");
  },
);

it("warns and returns the original HTML when the theme file is missing", async () => {
  await writeBundle();
  const warn = vi.fn();
  const { status } = await start(false, 0, {
    darkThemePath: join(root, "missing.css"),
    warn,
  });
  const url = `${status.origin}/?zoraTheme=1`;
  const get = await fetch(url);
  expect(get.status).toBe(200);
  expect(get.headers.get("cache-control")).toBe("no-store");
  expect(await get.text()).toBe(originalHtml);
  expect(warn).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining("zora-dark.css"),
    expect.objectContaining({ code: "ENOENT" }),
  );
  expect((await fetch(`${status.origin}${themeRoute}`)).status).toBe(404);
});

it("warns and returns unmodified HTML when there is no closing head tag", async () => {
  const html = "<!doctype html><title>OpenPencil</title>";
  await writeBundle(html);
  const warn = vi.fn();
  const { status } = await start(false, 0, { warn });
  const get = await fetch(`${status.origin}/?zoraTheme=1`);
  expect(get.status).toBe(200);
  expect(get.headers.get("cache-control")).toBe("no-store");
  expect(await get.text()).toBe(html);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("index.html"));
});

it("keeps main API healthy without a bundle", async () => {
  const app = appWith(await start());
  expect((await app.inject("/api/health")).statusCode).toBe(200);
  expect(
    (await app.inject("/api/editors/open-pencil/status")).json(),
  ).toMatchObject({
    available: false,
    reason: "missing_bundle",
    url: null,
  });
});

it("reports port conflicts and detects bundle corruption", async () => {
  await writeBundle();
  const service = await start();
  const port = Number(new URL(service.status.url ?? "").port);
  expect((await start(false, port)).status.reason).toBe("server_unavailable");
  expect(spawnSync(process.execPath, [verificationScript, root]).status).toBe(
    0,
  );
  await rm(join(root, "dist", "NotoSansSC-VF.ttf"));
  expect(spawnSync(process.execPath, [verificationScript, root]).status).toBe(
    1,
  );
  expect((await start()).status.reason).toBe("invalid_manifest");
  await writeFile(join(root, "version.json"), "{}");
  expect(spawnSync(process.execPath, [verificationScript, root]).status).toBe(
    1,
  );
});

it("creates and imports project files, streams exact source and returns conflict metadata", async () => {
  const openPencilRoot = fileURLToPath(
    new URL("../../../integrations/open-pencil/", import.meta.url),
  );
  const app = buildApp({
    env: { dataRoot: root, openPencilRoot, providerConnections: [] },
  });
  cleanup.push(() => app.close());
  const created = await app.inject({
    method: "POST",
    url: "/api/projects",
    payload: { name: "Document HTTP" },
  });
  expect(created.statusCode).toBe(201);
  const projectId = created.json().project.id;
  const projectUrl = `/api/projects/${projectId}/design-documents`;
  const blank = await app.inject({
    method: "POST",
    url: projectUrl,
    payload: {},
  });
  expect(blank.statusCode).toBe(201);
  const studio = (
    await app.inject({
      method: "POST",
      url: "/api/editors/open-pencil/standalone-workspace",
    })
  ).json();
  expect(studio.projectId).not.toBe(projectId);
  expect(blank.json()).toMatchObject({
    projectId: studio.projectId,
    revision: 1,
    previewAssetId: null,
  });
  const docUrl = `/api/design-documents/${blank.json().id}`;
  const source = await app.inject(`${docUrl}/source`);
  expect(source.statusCode).toBe(200);
  expect(source.headers).toMatchObject({
    "cache-control": "no-store",
    "x-zora-document-revision": "1",
  });
  expect(source.rawPayload).toEqual(
    await readFile(join(openPencilRoot, "templates", "blank-v0.19.0.fig")),
  );
  const payload = Buffer.concat([
    Buffer.from(
      '--zora-test\r\nContent-Disposition: form-data; name="file"; filename="Brand.fig"\r\nContent-Type: application/octet-stream\r\n\r\n',
    ),
    source.rawPayload,
    Buffer.from("\r\n--zora-test--\r\n"),
  ]);
  const imported = await app.inject({
    method: "POST",
    url: projectUrl,
    headers: { "content-type": "multipart/form-data; boundary=zora-test" },
    payload,
  });
  expect(imported.statusCode).toBe(201);
  expect(imported.json()).toMatchObject({
    title: "Brand",
    revision: 1,
    projectId: studio.projectId,
  });
  const headers = { "content-type": OPEN_PENCIL_FIG_MIME };
  const save = await app.inject({
    method: "PUT",
    url: `${docUrl}/source?baseRevision=1&commitId=${randomUUID()}`,
    headers,
    payload: source.rawPayload,
  });
  expect(save.statusCode).toBe(200);
  expect(save.json().revision).toBe(2);
  const stale = await app.inject({
    method: "PUT",
    url: `${docUrl}/source?baseRevision=1&commitId=${randomUUID()}`,
    headers,
    payload: source.rawPayload,
  });
  expect(stale.statusCode).toBe(409);
  expect(stale.json().error).toMatchObject({
    code: "revision_conflict",
    currentRevision: 2,
  });
  const unauthorized = buildApp({
    auth: { authenticate: async () => null },
    env: { dataRoot: root, openPencilRoot, providerConnections: [] },
  });
  cleanup.push(() => unauthorized.close());
  expect((await unauthorized.inject(docUrl)).statusCode).toBe(401);
  const otherUser = buildApp({
    auth: {
      authenticate: async () => ({
        accessToken: "synthetic",
        id: randomUUID(),
        email: "other@example.test",
        userMetadata: { createdFor: LOCAL_USER_ID },
      }),
    },
    env: { dataRoot: root, openPencilRoot, providerConnections: [] },
  });
  cleanup.push(() => otherUser.close());
  expect((await otherUser.inject(`${docUrl}/source`)).statusCode).toBe(404);
});

it("creates standalone cards, assigns them to folders and links another canvas in the same workspace", async () => {
  const openPencilRoot = fileURLToPath(
    new URL("../../../integrations/open-pencil/", import.meta.url),
  );
  const app = buildApp({
    env: { dataRoot: root, openPencilRoot, providerConnections: [] },
  });
  cleanup.push(() => app.close());
  const workspaceUrl = "/api/editors/open-pencil/standalone-workspace";
  const studioResponse = await app.inject({
    method: "POST",
    url: workspaceUrl,
  });
  expect(studioResponse.statusCode).toBe(200);
  expect(studioResponse.headers["cache-control"]).toBe("no-store");
  const studio = studioResponse.json();
  const folder = (
    await app.inject({
      method: "POST",
      url: "/api/workspace/project-folders",
      payload: { name: "Design" },
    })
  ).json().folder;
  const invalid = await app.inject({
    method: "POST",
    url: "/api/editors/open-pencil/standalone-documents",
    payload: { folderId: randomUUID() },
  });
  expect(invalid.statusCode).toBe(404);
  const blank = await app.inject({
    method: "POST",
    url: "/api/editors/open-pencil/standalone-documents",
    payload: { title: "Poster", folderId: folder.id },
  });
  expect(blank.statusCode, blank.body).toBe(201);
  const { document } = blank.json();
  expect(blank.json()).toMatchObject({
    projectId: studio.projectId,
    canvasId: studio.canvasId,
  });
  const db = new FileDatabase(root);
  const studioCanvas = () => db.rows("canvases", [studio.canvasId])[0]?.content;
  expect(studioCanvas()).toMatchObject({
    nodes: [{ data: { label: "Poster", designDocumentId: document.id } }],
  });
  const tree = () => app.inject("/api/workspace/project-tree");
  expect((await tree()).json().items).toMatchObject([
    {
      key: `open-pencil:${document.id}`,
      folderId: folder.id,
      origin: "standalone",
    },
  ]);

  const regular = (
    await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name: "Regular" },
    })
  ).json().project;
  const route = `/api/projects/${regular.id}/design-documents`;
  const wrong = await app.inject({
    method: "POST",
    url: `${route}?canvasId=${randomUUID()}`,
    payload: {},
  });
  expect(wrong.statusCode).toBe(400);
  expect(wrong.json().error.code).toBe("invalid_canvas");
  expect(db.rows("design_documents")).toHaveLength(1);
  const embedded = await app.inject({
    method: "POST",
    url: `${route}?canvasId=${regular.primaryCanvas.id}`,
    payload: { title: "Embedded" },
  });
  expect(embedded.statusCode).toBe(201);
  const embeddedKey = `open-pencil:${embedded.json().id}`;
  expect(
    (await tree()).json().items.map((item: { key: string }) => item.key),
  ).toContain(embeddedKey);
  for (const [action, payload] of [
    ["move", { itemKey: embeddedKey, folderId: folder.id }],
    ["pin", { itemKey: embeddedKey, pinned: true }],
  ] as const) {
    const response = await app.inject({
      method: "PUT",
      url: `/api/workspace/project-folders/items/${action}`,
      payload,
    });
    expect(response.statusCode).toBe(200);
  }

  const docUrl = `/api/design-documents/${document.id}`;
  expect(
    (
      await app.inject({
        method: "PATCH",
        url: docUrl,
        payload: { title: "Renamed" },
      })
    ).json().title,
  ).toBe("Renamed");
  expect(studioCanvas()).toMatchObject({
    nodes: [{ data: { label: "Renamed" } }],
  });
  expect((await app.inject({ method: "DELETE", url: docUrl })).statusCode).toBe(
    204,
  );
  expect(studioCanvas()).toMatchObject({ nodes: [] });
  expect(db.rows("design_documents", [document.id])[0]?.deleted_at).toEqual(
    expect.any(String),
  );
  expect(db.rows("workspace_settings")[0]?.project_folders).toMatchObject({
    itemFolderMap: {},
  });
  expect((await app.inject(docUrl)).statusCode).toBe(404);
});

it("returns registered 400 errors for invalid standalone requests, document mutations and uploads", async () => {
  const app = buildApp({ env: { dataRoot: root, providerConnections: [] } });
  cleanup.push(() => app.close());
  const standalone = "/api/editors/open-pencil/standalone-documents";
  const doc = "/api/design-documents";
  const projectId = randomUUID();
  const create = `/api/projects/${projectId}/design-documents`;
  const invalid = "invalid_design_document_request";
  const requests = [
    { method: "POST", url: standalone, payload: { title: "  " } },
    { method: "POST", url: standalone, payload: { folderId: "invalid" } },
    { method: "PATCH", url: `${doc}/invalid`, payload: { title: "Title" } },
    { method: "PATCH", url: `${doc}/${randomUUID()}`, payload: { title: "" } },
    { method: "DELETE", url: `${doc}/invalid` },
    { method: "POST", url: `${create}?canvasId=invalid`, payload: {} },
  ] as const;
  for (const request of requests) {
    const response = await app.inject(request);
    expect(response.statusCode, `${request.method} ${request.url}`).toBe(400);
    expect(response.json().error.code).toBe(invalid);
  }

  for (const filename of ["bad.txt", "bad.fig"]) {
    const response = await app.inject({
      method: "POST",
      url: create,
      headers: { "content-type": "multipart/form-data; boundary=fig-test" },
      payload: [
        "--fig-test",
        `Content-Disposition: form-data; name="file"; filename="${filename}"`,
        "Content-Type: application/octet-stream",
        "",
        "invalid ZIP",
        "--fig-test--",
        "",
      ].join("\r\n"),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("invalid_fig");
  }
});

it("renames and soft-deletes a PhotoCraft document and its canvas card only for the owner", async () => {
  const app = buildApp({ env: { dataRoot: root, providerConnections: [] } });
  const other = buildApp({
    auth: {
      authenticate: async () => ({
        accessToken: "synthetic",
        id: randomUUID(),
        email: "other@example.test",
        userMetadata: {},
      }),
    },
    env: { dataRoot: root, providerConnections: [] },
  });
  cleanup.push(
    () => app.close(),
    () => other.close(),
  );
  const studio = await app.inject({
    method: "POST",
    url: "/api/editors/open-pencil/standalone-workspace",
  });
  expect(studio.statusCode).toBe(200);
  const { projectId, canvasId } = studio.json();
  const database = new FileDatabase(root);
  const documentId = randomUUID();
  await database.transaction(
    (state) => {
      const asset = insertRecord(state, "asset_objects", {
        workspace_id: LOCAL_WORKSPACE_ID,
        project_id: projectId,
        bucket: "project-assets",
        object_path: `fixtures/${documentId}.pcraft`,
        mime_type: PHOTOCRAFT_MIME,
      });
      insertRecord(state, "design_documents", {
        id: documentId,
        workspace_id: LOCAL_WORKSPACE_ID,
        project_id: projectId,
        app_id: PHOTOCRAFT_APP_ID,
        created_by: LOCAL_USER_ID,
        title: "Photo before",
        source_asset_id: asset.id,
        editor_version: PHOTOCRAFT_EDITOR_VERSION,
      });
      const canvas = tableRows(state, "canvases").find(
        (row) => row.id === canvasId,
      );
      if (!canvas) throw new Error("Missing studio canvas");
      canvas.content = {
        ...(canvas.content as object),
        nodes: [
          {
            id: `photocraft-${documentId}`,
            type: PHOTOCRAFT_APP_ID,
            position: { x: 0, y: 0 },
            data: { label: "Photo before", designDocumentId: documentId },
          },
        ],
      };
    },
    ["workspaces", "projects", "canvases", "design_documents", "asset_objects"],
  );
  const url = `/api/design-documents/${documentId}`;
  const canvasContent = () => database.rows("canvases", [canvasId])[0]?.content;

  for (const response of [
    await other.inject({
      method: "PATCH",
      url,
      payload: { title: "Foreign edit" },
    }),
    await other.inject({ method: "DELETE", url }),
  ]) {
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe("design_document_not_found");
  }
  expect(database.rows("design_documents", [documentId])[0]).toMatchObject({
    title: "Photo before",
    deleted_at: null,
  });
  expect(canvasContent()).toMatchObject({
    nodes: [{ data: { label: "Photo before" } }],
  });

  const renamed = await app.inject({
    method: "PATCH",
    url,
    payload: { title: "Photo after" },
  });
  expect(renamed.statusCode).toBe(200);
  expect(renamed.json()).toMatchObject({
    id: documentId,
    appId: PHOTOCRAFT_APP_ID,
    title: "Photo after",
    revision: 1,
  });
  expect(canvasContent()).toMatchObject({
    nodes: [{ data: { label: "Photo after", designDocumentId: documentId } }],
  });
  expect((await app.inject({ method: "DELETE", url })).statusCode).toBe(204);
  expect(canvasContent()).toMatchObject({ nodes: [] });
  expect(
    database.rows("design_documents", [documentId])[0]?.deleted_at,
  ).toEqual(expect.any(String));
  const tree = (await app.inject("/api/workspace/project-tree")).json();
  expect(
    tree.items.some((item: { id: string }) => item.id === documentId),
  ).toBe(false);
});
