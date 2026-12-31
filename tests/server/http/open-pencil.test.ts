import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildApp } from "../../../apps/server/src/app.js";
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
  await rm(root, { recursive: true, force: true });
});

const digest = (value: string | Buffer) => ({
  bytes: Buffer.byteLength(value),
  sha256: createHash("sha256").update(value).digest("hex"),
});

async function writeBundle() {
  const inputs = {
    "index.html": "<!doctype html><title>OpenPencil test</title>",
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

async function start(coi = false, port = 0) {
  const service = await startOpenPencilStaticServer({
    root,
    port,
    coi,
    warn: vi.fn(),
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
    expect(home.headers.get("cache-control")).toBe("no-cache");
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
