import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerAddons } from "../../../apps/server/src/addons/registry.js";
import { buildApp } from "../../../apps/server/src/app.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { createRuntimeProviderConfigStore } from "../../../apps/server/src/config/runtime-provider-config.js";
import { registerAllProviders } from "../../../apps/server/src/generation/providers/register-all.js";
import {
  clearProviders,
  getAvailableVideoModels,
} from "../../../apps/server/src/generation/providers/registry.js";

let directory = "";
let app: ReturnType<typeof buildApp> | undefined;
afterEach(async () => {
  await app?.close();
  clearProviders();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function fixture() {
  directory = await mkdtemp(join(tmpdir(), "zora-addon-http-"));
  const store = createRuntimeProviderConfigStore(directory);
  await store.initialize([
    {
      providerId: "other",
      connectionId: "other-chat",
      protocol: "chat-completions",
      baseUrl: "https://example.test/v1",
      capabilities: ["chat"],
      models: ["gpt-4"],
      enabled: true,
      apiKey: "other-private-key",
    },
  ]);
  await store.update([
    {
      providerId: "ZHENZHEN",
      connectionId: "z-chat",
      protocol: "chat-completions",
      baseUrl: "https://api.seedance.nz/v1",
      capabilities: ["chat"],
      models: ["zhenzhen/gk-4.6"],
      enabled: true,
      apiKey: "test-private-key",
    },
    {
      providerId: "ZHENZHEN",
      connectionId: "z-image",
      protocol: "openai-image",
      baseUrl: "https://api.seedance.nz/v1",
      capabilities: ["image"],
      models: ["zhenzhen-image-g-v2.6-flare"],
      enabled: true,
    },
    {
      providerId: "ZHENZHEN",
      connectionId: "z-video",
      protocol: "openai-video",
      baseUrl: "https://api.seedance.nz/v1",
      capabilities: ["video"],
      models: ["MiniMax-H3"],
      enabled: true,
    },
  ]);
  let authenticated = true;
  const createJob = vi.fn();
  app = buildApp({
    env: { providerConnections: [], dataRoot: directory },
    providerSettingsStore: store,
    auth: {
      async authenticate() {
        return authenticated
          ? {
              id: "local",
              email: "local@example.test",
              accessToken: "local",
              userMetadata: {},
            }
          : null;
      },
    },
    jobService: { createJob } as never,
    viewerService: { ensureViewer: vi.fn() } as never,
  });
  return {
    app,
    store,
    createJob,
    signOut() {
      authenticated = false;
    },
  };
}

describe("plugin settings", () => {
  it("validates and authenticates the management API", async () => {
    const f = await fixture();
    const initial = await f.app.inject({ method: "GET", url: "/api/addons" });
    expect(initial.statusCode).toBe(200);
    expect(initial.json().addons).toContainEqual(
      expect.objectContaining({
        id: "zhenzhen",
        enabled: true,
        extensions: ["provider"],
      }),
    );
    expect(initial.body).not.toContain("test-private-key");
    expect(
      (
        await f.app.inject({
          method: "PATCH",
          url: "/api/addons/missing",
          payload: { enabled: false },
        })
      ).statusCode,
    ).toBe(404);
    for (const payload of [
      { enabled: "false" },
      {},
      { enabled: false, apiKey: "secret" },
    ] as const) {
      expect(
        (
          await f.app.inject({
            method: "PATCH",
            url: "/api/addons/zhenzhen",
            payload,
          })
        ).statusCode,
      ).toBe(400);
    }
    f.signOut();
    expect(
      (await f.app.inject({ method: "GET", url: "/api/addons" })).statusCode,
    ).toBe(401);
    expect(
      (
        await f.app.inject({
          method: "PATCH",
          url: "/api/addons/zhenzhen",
          payload: { enabled: false },
        })
      ).statusCode,
    ).toBe(401);
    expect(f.store.isAddonEnabled("zhenzhen")).toBe(true);
  });

  it("registers generated connection IDs and preserves existing model references through edits and deletion", async () => {
    const f = await fixture();
    const models = async () =>
      (await f.app.inject("/api/image-models")).json().models;
    const legacy = "other/other-chat:gpt-4";
    const created = await f.app.inject({
      method: "POST",
      url: "/api/provider-settings/connections",
      payload: {
        providerId: "other",
        displayName: "Image relay",
        protocol: "openai-image",
        baseUrl: "https://relay.test/v1",
        apiKey: "fixture-private-key",
        models: ["gpt-image-2.6-flare"],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { connectionId } = created.json().connection;
    const model = expect.objectContaining({
      id: `other/${connectionId}:gpt-image-2.6-flare`,
    });
    expect(await models()).toContainEqual(model);
    const updated = await f.app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: {
        providers: [
          {
            connectionId,
            displayName: "New image relay name",
            baseUrl: "https://relay.test/v1",
          },
          {
            connectionId: "other-chat",
            displayName: "New chat relay name",
            baseUrl: "https://example.test/v1",
          },
        ],
      },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(await models()).toContainEqual(model);
    const removed = await f.app.inject({
      method: "DELETE",
      url: `/api/provider-settings/${connectionId}`,
    });
    expect(removed.statusCode).toBe(200);
    expect(await models()).not.toContainEqual(model);
    expect((await f.app.inject("/api/models")).json().models).toContainEqual(
      expect.objectContaining({ id: legacy }),
    );
  });

  it("removes plugin models immediately, blocks stale submissions and restores the saved configuration", async () => {
    const f = await fixture();
    const paths = ["/api/models", "/api/image-models", "/api/video-models"];
    const before = await Promise.all(
      paths.map(
        async (url) =>
          (await f.app.inject({ method: "GET", url })).json().models,
      ),
    );
    for (const models of before)
      expect(
        models.some((model: { id: string }) =>
          model.id.startsWith("ZHENZHEN/"),
        ),
      ).toBe(true);
    expect(
      (
        await f.app.inject({
          method: "PATCH",
          url: "/api/addons/zhenzhen",
          payload: { enabled: false },
        })
      ).statusCode,
    ).toBe(200);
    for (const url of paths) {
      const models = (await f.app.inject({ method: "GET", url })).json().models;
      expect(
        models.some((model: { id: string }) =>
          model.id.startsWith("ZHENZHEN/"),
        ),
      ).toBe(false);
    }
    const chat = (
      await f.app.inject({ method: "GET", url: "/api/models" })
    ).json().models;
    expect(chat).toContainEqual(
      expect.objectContaining({ id: "other/other-chat:gpt-4" }),
    );
    const settings = (
      await f.app.inject({ method: "GET", url: "/api/provider-settings" })
    ).json();
    const builtinIds = [
      "deepseek",
      ...providerAddons.map((addon) => addon.builtin.providerId),
    ];
    expect(settings.builtinProviderIds).toEqual(
      builtinIds.filter((id) => id !== "ZHENZHEN"),
    );
    expect(
      settings.providers.some(
        (connection: { providerId: string }) =>
          connection.providerId === "ZHENZHEN",
      ),
    ).toBe(false);
    expect(
      f.store
        .getConnections()
        .find((connection) => connection.connectionId === "z-video"),
    ).toMatchObject({
      enabled: true,
      models: ["MiniMax-H3"],
      apiKey: "test-private-key",
    });
    const saved = await f.app.inject({
      method: "PATCH",
      url: "/api/provider-settings/connections/z-video",
      payload: { models: ["MiniMax-H3"] },
    });
    expect(saved.statusCode).toBe(404);
    expect(
      (
        await f.app.inject({
          method: "PUT",
          url: "/api/provider-settings",
          payload: {
            providers: [
              {
                providerId: "ZHENZHEN",
                connectionId: "z-video",
                protocol: "openai-video",
                baseUrl: "https://api.seedance.nz/v1",
                capabilities: ["video"],
                models: ["MiniMax-H3"],
                enabled: true,
              },
            ],
          },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await f.app.inject({ method: "GET", url: "/api/video-models" })).json()
        .models,
    ).toEqual([]);
    for (const [url, model] of [
      [
        "/api/jobs/image-generation",
        "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-flare",
      ],
      ["/api/jobs/video-generation", "ZHENZHEN/z-video:MiniMax-H3"],
      ["/api/agent/generate-video", "ZHENZHEN/z-video:MiniMax-H3"],
    ] as const) {
      const response = await f.app.inject({
        method: "POST",
        url,
        payload: { prompt: "test", model },
      });
      expect(response.statusCode).toBe(400);
      expect(response.body).toContain(
        url.includes("image-generation")
          ? "No provider registered"
          : "Video model is not available",
      );
    }
    expect(f.createJob).not.toHaveBeenCalled();
    expect(
      (
        await f.app.inject({
          method: "PATCH",
          url: "/api/addons/zhenzhen",
          payload: { enabled: true },
        })
      ).statusCode,
    ).toBe(200);
    const after = await Promise.all(
      paths.map(
        async (url) =>
          (await f.app.inject({ method: "GET", url })).json().models,
      ),
    );
    expect(after).toEqual(before);
    const restoredSettings = (
      await f.app.inject({ method: "GET", url: "/api/provider-settings" })
    ).json();
    expect(restoredSettings.builtinProviderIds).toEqual(builtinIds);
    expect(restoredSettings.providers).toContainEqual(
      expect.objectContaining({
        connectionId: "z-video",
        enabled: true,
        models: ["MiniMax-H3"],
        hasKey: true,
      }),
    );

    await f.store.setAddonEnabled("zhenzhen", false);
    const workerStore = createRuntimeProviderConfigStore(directory);
    await workerStore.initialize([]);
    clearProviders();
    registerAllProviders(
      loadServerEnv(
        { providerConnections: workerStore.getActiveConnections(true) },
        {},
      ),
    );
    expect(getAvailableVideoModels()).toContainEqual(
      expect.objectContaining({ id: "ZHENZHEN/z-video:MiniMax-H3" }),
    );
  });
});
