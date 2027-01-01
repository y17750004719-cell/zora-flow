import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildApp } from "../../../apps/server/src/app.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { createLocalRequestAuthenticator } from "../../../apps/server/src/database/user.js";
import { createDesignAppManager } from "../../../apps/server/src/features/editors/design-app-manager.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";

it("authenticates, validates input and exposes live status through both legacy endpoints", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-design-apps-http-"));
  const env = {
    dataRoot: root,
    localStorageRoot: join(root, "storage"),
    port: 0,
    providerConnections: [],
  };
  const client = createLocalClient(env);
  const manager = createDesignAppManager({
    client,
    projectRoot: root,
    environment: { ZORA_PHOTOCRAFT_DIR: join(root, "custom") },
    getGlobalProxy: () => ({ enabled: false, managed: false }),
    warn: () => {},
  });
  const auth = createLocalRequestAuthenticator();
  const app = buildApp({
    env,
    designAppManager: manager,
    auth: {
      authenticate: (request) =>
        request.headers.authorization === "Bearer test"
          ? auth.authenticate(request)
          : Promise.resolve(null),
    },
  });
  try {
    await manager.initialize();
    const headers = { authorization: "Bearer test" };
    expect((await app.inject("/api/design-apps")).statusCode).toBe(401);
    const list = await app.inject({ url: "/api/design-apps", headers });
    expect(list.headers["cache-control"]).toBe("no-store");
    expect(list.json().apps).toHaveLength(2);
    expect(client.database.rows("workspace_settings")).toEqual([]);
    const patch = (id: string, payload: object) =>
      app.inject({
        method: "PATCH",
        url: `/api/design-apps/${id}`,
        headers,
        payload,
      });
    expect((await patch("missing", { enabled: false })).statusCode).toBe(400);
    expect((await patch("photocraft", { enabled: "false" })).statusCode).toBe(
      400,
    );
    const conflict = await app.inject({
      method: "POST",
      url: "/api/design-apps/photocraft/install",
      headers,
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({
      error: {
        code: "conflict",
        message: expect.stringContaining("自定义运行包目录"),
      },
    });
    for (const id of ["open-pencil", "photocraft"]) {
      const url = `/api/editors/${id}/status`;
      expect((await app.inject(url)).json().reason).toBe("missing_bundle");
      expect((await patch(id, { enabled: false })).statusCode).toBe(200);
      expect((await app.inject(url)).json()).toMatchObject({
        enabled: false,
        available: false,
        reason: "disabled",
      });
    }
  } finally {
    await app.close();
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});
