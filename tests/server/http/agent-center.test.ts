import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { createAgentCatalog } from "../../../apps/server/src/agent-registry/catalog.js";
import { createAgentDetector } from "../../../apps/server/src/agent-registry/detector.js";
import { createAgentIcons } from "../../../apps/server/src/agent-registry/icons.js";
import { createAgentInstaller } from "../../../apps/server/src/agent-registry/installer.js";
import { createRuntimeAgentRunnerConfigStore } from "../../../apps/server/src/config/runtime-agent-runner-config.js";
import { createLocalRequestAuthenticator } from "../../../apps/server/src/database/user.js";
import { registerAgentCenterRoutes } from "../../../apps/server/src/http/agent-center.js";

it("authenticates routes and serves safe icons and configuration using offline mocks", async () => {
  const root = await mkdtemp(join(tmpdir(), "agent-center-http-"));
  const app = Fastify();
  try {
    const store = createRuntimeAgentRunnerConfigStore(root);
    await store.initialize();
    const registry = {
      version: "1",
      agents: [
        {
          id: "demo",
          name: "Demo",
          version: "1.0.0",
          icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/demo.svg",
          distribution: {
            binary: {
              fixture: {
                archive: "https://example.com/demo",
                cmd: "demo",
                sha256: createHash("sha256").update("fixture").digest("hex"),
              },
            },
          },
        },
      ],
    };
    const fetcher = vi.fn(async (input: string | URL | Request) =>
      String(input).endsWith(".svg")
        ? new Response(
            '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><path d="M0 0"/></svg>',
          )
        : new Response(JSON.stringify(registry)),
    );
    const catalog = createAgentCatalog(root, {
      fetcher: fetcher as typeof fetch,
    });
    const bin = join(root, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "agy"), "fixture", { mode: 0o700 });
    const detector = createAgentDetector(root, {
      path: bin,
      probeVersion: async () => "1.6.1",
      home: root,
      probeNativeCodex: async () => ({ installed: false }),
    });
    const installer = createAgentInstaller(root, {
      store,
      platform: "fixture",
      getCatalog: () => catalog.getCatalog(),
      open: async () => new Response("fixture"),
    });
    const local = createLocalRequestAuthenticator();
    registerAgentCenterRoutes(app, {
      store,
      catalog,
      detector,
      installer,
      icons: createAgentIcons(root, { fetcher: fetcher as typeof fetch }),
      auth: {
        authenticate: (request) =>
          request.headers.authorization
            ? local.authenticate(request)
            : Promise.resolve(null),
      },
    });
    const base = "/api/agent-center";
    for (const [method, url] of [
      ["GET", `${base}/overview`],
      ["GET", "/api/agent-registry/icons/demo"],
      ["PUT", `${base}/defaults`],
      ["PUT", `${base}/agents/demo/config`],
      ["POST", `${base}/agents/demo/install`],
      ["POST", `${base}/agents/demo/update`],
      ["GET", `${base}/agents/demo/install-status`],
      ["DELETE", `${base}/agents/demo/uninstall`],
    ] as const)
      expect((await app.inject({ method, url })).statusCode).toBe(401);
    const headers = { authorization: "Bearer fixture" };
    const overview = await app.inject({
      url: `${base}/overview?refresh=1`,
      headers,
    });
    expect(overview.statusCode).toBe(200);
    expect(
      overview.json().catalog.map((entry: { id: string }) => entry.id),
    ).toEqual(["codex", "demo", "antigravity-acp"]);
    expect(overview.json().agents).toContainEqual(
      expect.objectContaining({
        id: "antigravity-acp",
        config: expect.objectContaining({ enabled: true }),
      }),
    );
    const icon = await app.inject({
      url: "/api/agent-registry/icons/demo",
      headers,
    });
    expect(icon.headers["content-security-policy"]).toBe("sandbox");
    expect(icon.headers["x-content-type-options"]).toBe("nosniff");
    expect(icon.body).not.toContain("script");
    const enableResponse = await app.inject({
      method: "PUT",
      url: `${base}/agents/demo/config`,
      headers,
      payload: { enabled: true },
    });
    expect(enableResponse.statusCode, enableResponse.body).toBe(200);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/agents/demo/config`,
          headers,
          payload: { defaultModel: "fixture", binaryPath: "/fixture/demo" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/agents/demo/config`,
          headers,
          payload: { defaultModel: null, binaryPath: null },
        })
      ).statusCode,
    ).toBe(200);
    expect(store.getState().agents.demo?.defaultModel).toBeUndefined();
    expect(store.getState().agents.demo?.binaryPath).toBeUndefined();
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/defaults`,
          headers,
          payload: { defaultEngine: "demo" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/agents/demo/config`,
          headers,
          payload: { apiKey: "secret" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/agents/demo/install`,
          headers,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({ url: `${base}/agents/demo/install-status`, headers })
      ).json(),
    ).toMatchObject({ status: "completed" });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${base}/agents/demo/update`,
          headers,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `${base}/agents/demo/uninstall`,
          headers,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${base}/agents/not-found/config`,
          headers,
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          url: "/api/agent-registry/icons/not-found",
          headers,
        })
      ).statusCode,
    ).toBe(404);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
