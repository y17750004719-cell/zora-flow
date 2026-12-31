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
import { LOCAL_USER_ID, OPEN_PENCIL_FIG_MIME } from "@zora/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildApp } from "../../../apps/server/src/app.js";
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
  expect(blank.json()).toMatchObject({
    projectId,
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
    projectId,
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
