import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LOCAL_WORKSPACE_ID } from "@zora/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { createLocalRequestAuthenticator } from "../../../../apps/server/src/database/user.js";
import { createViewerService } from "../../../../apps/server/src/features/bootstrap/ensure-user-foundation.js";
import { createDesignAppManager } from "../../../../apps/server/src/features/editors/design-app-manager.js";
import { photoCraftRequiredFiles } from "../../../../apps/server/src/features/editors/photocraft-static-server.js";
import { createSettingsService } from "../../../../apps/server/src/features/settings/settings-service.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";

let root: string;
const managers: ReturnType<typeof createDesignAppManager>[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zora-design-apps-"));
});
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.close();
  closeSqlite(root);
  await rm(root, { force: true, recursive: true });
});

async function fixture() {
  const port = await new Promise<number>((accept, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => {
        if (error || !address || typeof address === "string")
          reject(error ?? new Error("Missing loopback port"));
        else accept(address.port);
      });
    });
  });
  const client = createLocalClient({
    dataRoot: root,
    localStorageRoot: join(root, "storage"),
    port: 0,
  });
  const getAdminClient = () => client;
  const viewer = createViewerService({
    getAdminClient,
  });
  const settings = createSettingsService({ createUserClient: getAdminClient });
  const user = await createLocalRequestAuthenticator().authenticate({
    headers: {},
  });
  if (!user) throw new Error("Missing local user");
  const ensureSettings = async () => {
    await viewer.ensureViewer(user);
    return settings.getWorkspaceSettings(user, LOCAL_WORKSPACE_ID);
  };
  const start = async (overrides: NodeJS.ProcessEnv = {}) => {
    const manager = createDesignAppManager({
      client,
      projectRoot: root,
      environment: {
        ZORA_OPEN_PENCIL_PORT: "0",
        ZORA_PHOTOCRAFT_PORT: String(port),
        ...overrides,
      },
      getGlobalProxy: () => ({ enabled: false, managed: true }),
      warn: vi.fn(),
    });
    managers.push(manager);
    await manager.initialize();
    return manager;
  };
  return { client, start, port, ensureSettings };
}

async function writeBundle(
  root: string,
  files: readonly string[],
  directory = "dist",
) {
  const records = [];
  for (const file of files) {
    const content =
      file === "index.html" ? "<html><body>fixture</body></html>" : "fixture";
    const path = join(root, directory, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    records.push([
      file,
      {
        bytes: Buffer.byteLength(content),
        sha256: createHash("sha256").update(content).digest("hex"),
      },
    ]);
  }
  await writeFile(
    join(root, "version.json"),
    JSON.stringify({
      tag: "v0.20.2",
      commit: "a".repeat(40),
      files: Object.fromEntries(records),
    }),
  );
}

it("reads cold settings without seeding rows, persists on PATCH and rebinds the same port", async () => {
  const { client, start, port, ensureSettings } = await fixture();
  await writeBundle(join(root, "integrations", "open-pencil"), [
    "index.html",
    "NotoSansSC-VF.ttf",
    "NotoSansSC-OFL.txt",
    "LICENSE",
  ]);
  await writeBundle(
    join(root, "integrations", "photocraft"),
    photoCraftRequiredFiles,
  );
  const manager = await start();
  expect(client.database.rows("workspace_settings")).toEqual([]);
  const openPencil = manager.status("open-pencil");
  const url = `http://127.0.0.1:${port}/`;
  expect(await (await fetch(url)).text()).toContain("fixture");
  await manager.setEnabled("photocraft", false, ensureSettings);
  expect(manager.status("photocraft")).toMatchObject({
    enabled: false,
    available: false,
    reason: "disabled",
  });
  await expect(fetch(url)).rejects.toThrow();
  expect(manager.status("open-pencil")).toEqual(openPencil);
  expect(client.database.rows("workspace_settings")[0]).toMatchObject({
    workspace_id: LOCAL_WORKSPACE_ID,
    design_apps: { photocraft: false },
  });
  const enabled = await manager.setEnabled("photocraft", true, ensureSettings);
  expect(enabled).toMatchObject({
    state: "running",
    url,
    port,
    fileCount: photoCraftRequiredFiles.length,
  });
  await manager.setEnabled("photocraft", false, ensureSettings);
  await manager.close();
  const restarted = await start();
  expect(restarted.status("photocraft").reason).toBe("disabled");
  expect(restarted.status("open-pencil").available).toBe(true);
});

it("runs one installer per application, rechecks files and hot starts a missing bundle", async () => {
  const { start } = await fixture();
  const bundleRoot = join(root, "integrations", "photocraft");
  await writeBundle(bundleRoot, photoCraftRequiredFiles, "staged-dist");
  const scriptDir = join(bundleRoot, "scripts");
  await mkdir(scriptDir);
  await writeFile(
    join(scriptDir, "install-bundle.mjs"),
    `
    import { rename } from "node:fs/promises";
    import { fileURLToPath } from "node:url";
    if (process.argv[2] !== "--force") process.exit(1);
    await rename(fileURLToPath(new URL("../staged-dist", import.meta.url)),
      fileURLToPath(new URL("../dist", import.meta.url)));
  `,
  );
  const manager = await start();
  expect(manager.list().find((app) => app.id === "photocraft")).toMatchObject({
    state: "missing_bundle",
    version: "v0.20.2",
  });
  expect(manager.install("photocraft").state).toBe("installing");
  expect(() => manager.install("photocraft")).toThrow("安装中");
  await vi.waitFor(() =>
    expect(manager.list().find((app) => app.id === "photocraft")).toMatchObject(
      {
        state: "running",
        integrity: "passed",
        install: { state: "succeeded" },
      },
    ),
  );
});

it("verifies a custom run directory without permitting installation", async () => {
  const { start } = await fixture();
  const custom = join(root, "external");
  await writeBundle(custom, photoCraftRequiredFiles);
  const manager = await start({ ZORA_PHOTOCRAFT_DIR: custom });
  expect(() => manager.install("photocraft")).toThrow("自定义运行包目录");
  expect(await manager.verify("photocraft")).toMatchObject({
    directoryOverride: custom,
    integrity: "passed",
  });
});
