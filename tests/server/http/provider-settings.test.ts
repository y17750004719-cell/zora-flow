import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProviderConnection } from "../../../apps/server/src/config/env.js";
import { createRuntimeProviderConfigStore } from "../../../apps/server/src/config/runtime-provider-config.js";
import type { RequestAuthenticator } from "../../../apps/server/src/database/user.js";
import { registerProviderSettingsRoutes } from "../../../apps/server/src/http/provider-settings.js";

describe("provider settings routes", () => {
  let directory = "";
  let app: ReturnType<typeof Fastify> | undefined;

  afterEach(async () => {
    await app?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("uses bearer as the historical MJ auth default and blocks saved keys through an unverified draft proxy", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-mj-settings-route-"));
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: 1, result: [] }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test server port");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([
      {
        providerId: "midjourney-proxy",
        connectionId: "mj-saved",
        protocol: "midjourney-proxy",
        apiKey: "saved-secret",
        baseUrl,
        capabilities: ["image"],
        models: [],
        enabled: true,
      },
    ]);
    app = Fastify();
    await registerProviderSettingsRoutes(app, {
      auth: {
        async authenticate() {
          return {
            id: "user",
            email: "user@example.test",
            accessToken: "token",
            userMetadata: {},
          };
        },
      },
      store,
      onChange: vi.fn(),
    });
    try {
      const defaultAuth = await app.inject({
        method: "POST",
        url: "/api/provider-settings/test-connection",
        payload: {
          connectionId: "mj-saved",
          midjourneyConfig: { authMode: "bearer" },
        },
      });
      expect(defaultAuth.statusCode).toBe(200);
      const unverifiedProxy = await app.inject({
        method: "POST",
        url: "/api/provider-settings/test-connection",
        payload: {
          connectionId: "mj-saved",
          proxy: { mode: "custom", url: "http://127.0.0.1:9" },
        },
      });
      expect(unverifiedProxy.statusCode).toBe(400);
      expect(unverifiedProxy.json().message).toContain("重新输入 API Key");
    } finally {
      server.close();
      await once(server, "close");
    }
  });

  it("creates official fixed search IDs, updates fields in place, and rejects other fixed IDs", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-official-image-search-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([]);
    app = Fastify();
    await registerProviderSettingsRoutes(app, {
      auth: {
        authenticate: async () => ({
          id: "local-user",
          email: "local@example.test",
          accessToken: "local",
          userMetadata: {},
        }),
      },
      store,
      onChange: vi.fn(),
    });
    const fixture = {
      providerId: "image-search",
      protocol: "image-search",
      connectionId: "serper",
      baseUrl: "https://google.serper.dev",
      capabilities: ["search"],
      models: [],
      enabled: true,
      apiKey: "first-fixture-key",
      imageSearchConfig: {
        engine: "serper",
        priority: 100,
        safeSearch: "moderate",
      },
    };
    const create = (payload: object) =>
      app?.inject({
        method: "POST",
        url: "/api/provider-settings/connections",
        payload,
      });
    for (const invalid of [
      { connectionId: "fixed" },
      {
        connectionId: "unsupported",
        imageSearchConfig: { engine: "unsupported" },
      },
      { connectionId: "tavily" },
      { providerId: "custom-search" },
      { protocol: "responses", imageSearchConfig: undefined },
    ]) {
      expect((await create({ ...fixture, ...invalid }))?.statusCode).toBe(400);
    }
    const created = await create(fixture);
    expect(created?.statusCode, created?.body).toBe(201);
    expect(created?.json().connection).toMatchObject({
      connectionId: "serper",
      hasKey: true,
    });
    expect(created?.body).not.toContain(fixture.apiKey);
    const { connectionId, protocol, baseUrl } = fixture;
    const patch = {
      connectionId,
      protocol,
      baseUrl,
      enabled: false,
      proxy: { mode: "direct" },
      imageSearchConfig: {
        engine: "serper",
        priority: 45,
        safeSearch: "strict",
      },
    };
    const updated = await app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: { providers: [patch] },
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(updated.json().providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ...patch,
          proxy: expect.objectContaining(patch.proxy),
          hasKey: true,
        }),
      ]),
    );
    expect(
      store
        .getConnections()
        .find((connection) => connection.connectionId === "serper")?.apiKey,
    ).toBe(fixture.apiKey);
    const second = await create({
      ...fixture,
      connectionId: "tavily",
      baseUrl: "https://api.tavily.com",
      imageSearchConfig: { ...fixture.imageSearchConfig, engine: "tavily" },
    });
    expect(second?.statusCode, second?.body).toBe(201);
  });

  it("requires authentication and never returns the saved API key", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-provider-settings-route-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([
      {
        providerId: "change2pro",
        connectionId: "image-openai",
        protocol: "openai-image",
        apiKey: "secret-key-123",
        baseUrl: "https://api.example.test/v1",
        capabilities: ["image"],
        models: ["gpt-image-test"],
        enabled: true,
      },
    ]);
    let authenticated = false;
    const auth: RequestAuthenticator = {
      async authenticate() {
        return authenticated
          ? {
              id: "local-user",
              email: "local@example.test",
              accessToken: "local",
              userMetadata: {},
            }
          : null;
      },
    };
    const onChange = vi.fn();
    app = Fastify();
    await registerProviderSettingsRoutes(app, { auth, store, onChange });

    expect(
      (await app.inject({ method: "GET", url: "/api/provider-settings" }))
        .statusCode,
    ).toBe(401);
    authenticated = true;
    const response = await app.inject({
      method: "GET",
      url: "/api/provider-settings",
    });
    const body = response.json();
    const json = await readFile(
      join(directory, "provider_connections.json"),
      "utf8",
    );

    expect(response.statusCode).toBe(200);
    expect(JSON.stringify(body)).not.toContain("secret-key-123");
    expect(body.providers[0]).toMatchObject({
      hasKey: true,
      keyPreview: "secret-k********-123",
    });
    expect(json).not.toContain("secret-key-123");
    expect(onChange).not.toHaveBeenCalled();

    const update = await app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: {
        providers: [
          {
            connectionId: "image-openai",
            baseUrl: "https://images.example.test/v1",
            apiKey: "new-secret-456",
            modelContexts: { "gpt-image-test": { contextWindow: 128000 } },
          },
        ],
      },
    });
    expect(update.statusCode).toBe(200);
    expect(update.body).not.toContain("new-secret-456");
    expect(update.json().providers[0].modelContexts).toEqual({
      "gpt-image-test": { contextWindow: 128000 },
    });
    expect(update.json().providers[0].keyPreview).toBe("new-secr********-456");
    expect(onChange).toHaveBeenCalledOnce();

    const add = await app.inject({
      method: "POST",
      url: "/api/provider-settings/connections",
      payload: {
        providerId: "openai",
        protocol: "openai-image",
        baseUrl: "https://openai.example/v1",
        capabilities: ["image"],
        models: ["dall-e-test"],
        apiKey: "backup-secret",
      },
    });
    expect(add.statusCode).toBe(201);
    expect(add.body).not.toContain("backup-secret");
    const created = add.json().connection;
    expect(created.providerId).toBe("openai");
    expect(add.json().providers).toContainEqual(created);
    const remove = await app.inject({
      method: "DELETE",
      url: `/api/provider-settings/${created.connectionId}`,
    });
    expect(remove.statusCode).toBe(200);
    expect(remove.json().providers).not.toContainEqual(created);
  });

  it("marks DeepSeek official as built in, fixes its endpoint, and prevents deletion", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-deepseek-provider-route-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([
      {
        providerId: "deepseek",
        connectionId: "deepseek-official",
        protocol: "responses",
        apiKey: "deepseek-secret",
        baseUrl: "https://api.deepseek.com",
        capabilities: ["chat"],
        models: ["deepseek-flash"],
        enabled: true,
      },
    ]);
    const auth: RequestAuthenticator = {
      async authenticate() {
        return {
          id: "local-user",
          email: "local@example.test",
          accessToken: "local",
          userMetadata: {},
        };
      },
    };
    app = Fastify();
    await registerProviderSettingsRoutes(app, {
      auth,
      store,
      onChange: vi.fn(),
    });

    const listing = await app.inject({
      method: "GET",
      url: "/api/provider-settings",
    });
    expect(listing.json().providers[0]).toMatchObject({
      isBuiltin: true,
      providerId: "deepseek",
      connectionId: "deepseek-official",
    });
    expect(listing.body).not.toContain("deepseek-secret");

    const changedEndpoint = await app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: {
        providers: [
          {
            providerId: "deepseek",
            connectionId: "deepseek-official",
            protocol: "responses",
            baseUrl: "https://relay.example/v1",
            capabilities: ["chat"],
            models: ["deepseek-flash"],
          },
        ],
      },
    });
    expect(changedEndpoint.statusCode).toBe(400);

    const changedProtocol = await app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: {
        providers: [
          {
            providerId: "deepseek",
            connectionId: "deepseek-official",
            protocol: "chat-completions",
            baseUrl: "https://api.deepseek.com",
            capabilities: ["chat"],
            models: ["deepseek-flash"],
            webToolsEnabled: true,
          },
        ],
      },
    });
    expect(changedProtocol.statusCode).toBe(200);
    expect(changedProtocol.json().providers[0].protocol).toBe(
      "chat-completions",
    );
    expect(changedProtocol.json().providers[0].webToolsEnabled).toBe(true);
    expect(
      store
        .getConnections()
        .filter(
          (item) => !["ZHENZHEN", "runninghub"].includes(item.providerId),
        )[0]?.protocol,
    ).toBe("chat-completions");
    expect(
      store
        .getConnections()
        .filter(
          (item) => !["ZHENZHEN", "runninghub"].includes(item.providerId),
        )[0]?.webToolsEnabled,
    ).toBe(true);

    const remove = await app.inject({
      method: "DELETE",
      url: "/api/provider-settings/deepseek-official",
    });
    expect(remove.statusCode).toBe(400);
    expect(
      store
        .getConnections()
        .filter(
          (item) => !["ZHENZHEN", "runninghub"].includes(item.providerId),
        ),
    ).toHaveLength(1);
  });

  it.each(["", "tiny", "123456789012"])(
    "fully masks short saved keys and handles an absent key (length %s)",
    async (apiKey) => {
      directory = await mkdtemp(join(tmpdir(), "zora-provider-key-mask-"));
      const store = createRuntimeProviderConfigStore(directory);
      await store.initialize([
        {
          providerId: "test",
          connectionId: "chat-test",
          protocol: "responses",
          ...(apiKey ? { apiKey } : {}),
          baseUrl: "https://api.example.test/v1",
          capabilities: ["chat"],
          models: ["test-model"],
          enabled: true,
        },
      ]);
      const auth: RequestAuthenticator = {
        async authenticate() {
          return {
            id: "local-user",
            email: "local@example.test",
            accessToken: "local",
            userMetadata: {},
          };
        },
      };
      app = Fastify();
      await registerProviderSettingsRoutes(app, {
        auth,
        store,
        onChange: vi.fn(),
      });

      const response = await app.inject({
        method: "GET",
        url: "/api/provider-settings",
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().providers[0]).toMatchObject({
        hasKey: Boolean(apiKey),
        keyPreview: apiKey ? "********" : "",
      });
      if (apiKey) expect(response.body).not.toContain(apiKey);
    },
  );
});

describe("provider model discovery and import", () => {
  let directory: string;
  let app: ReturnType<typeof Fastify>;
  let store: ReturnType<typeof createRuntimeProviderConfigStore>;
  let authenticated: boolean;
  const fetchModels = vi.fn<typeof fetch>();
  const onChange = vi.fn();
  const connection: ProviderConnection = {
    providerId: "test",
    connectionId: "chat-test",
    protocol: "responses",
    baseUrl: "https://api.example.test/v1",
    apiKey: "provider-secret-key",
    capabilities: ["chat"],
    models: ["existing-model"],
    enabled: true,
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    authenticated = true;
    directory = await mkdtemp(join(tmpdir(), "zora-fetch-models-"));
    store = createRuntimeProviderConfigStore(directory);
    await store.initialize([connection]);
    app = Fastify();
    await registerProviderSettingsRoutes(app, {
      store,
      onChange,
      auth: {
        async authenticate() {
          return authenticated
            ? {
                id: "local-user",
                email: "local@example.test",
                accessToken: "local",
                userMetadata: {},
              }
            : null;
        },
      },
    });
    vi.stubGlobal("fetch", fetchModels);
    fetchModels.mockResolvedValue(Response.json({ data: [{ id: "gpt-4" }] }));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });

  it.each([
    {
      method: "GET",
      url: "/api/provider-settings/models?connectionId=chat-test",
    },
    {
      method: "PATCH",
      url: "/api/provider-settings/connections/chat-test",
      payload: { models: ["gpt-4"] },
    },
    {
      method: "POST",
      url: "/api/provider-settings/models/preview",
      payload: {
        providerId: "preview",
        protocol: "responses",
        baseUrl: "https://preview.example.test",
        apiKey: "temporary-secret",
      },
    },
  ] as const)(
    "authenticates $method $url before accessing providers",
    async (request) => {
      authenticated = false;
      const response = await app.inject(request);
      expect(response.statusCode).toBe(401);
      expect(response.body).not.toContain(connection.apiKey);
      expect(fetchModels).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("creates same-name connections with generated IDs and keeps legacy updates on the original identity", async () => {
    const models = ["gpt-4", "dall-e-3", "sora-2"];
    const payload = {
      providerId: "test",
      newProvider: false,
      protocol: "responses",
      baseUrl: "https://api.example.test/v1",
      apiKey: "new-private-key",
      capabilities: ["chat", "image", "video"],
      models,
    };
    const url = "/api/provider-settings/connections";
    const create = (body: Record<string, unknown> = payload) =>
      app.inject({ method: "POST", url, payload: body });
    authenticated = false;
    expect((await create()).statusCode).toBe(401);
    authenticated = true;
    expect(
      (
        await create({
          ...payload,
          connectionId: connection.connectionId,
        })
      ).statusCode,
    ).toBe(400);
    const [first, second] = await Promise.all([create(), create()]);
    const ids = [first, second].map((response) => {
      expect(response.statusCode, response.body).toBe(201);
      expect(response.body).not.toContain(payload.apiKey);
      const created = response.json().connection;
      expect(created).toMatchObject({
        providerId: payload.providerId,
        hasKey: true,
      });
      expect(created.connectionId).toMatch(
        /^conn-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(response.json().providers).toContainEqual(created);
      return created.connectionId;
    });
    expect(ids[0]).not.toBe(ids[1]);
    const reloaded = await store.reload();
    for (const id of ids)
      expect(reloaded.find((item) => item.connectionId === id)).toMatchObject({
        providerId: payload.providerId,
        protocol: payload.protocol,
        baseUrl: payload.baseUrl,
        capabilities: payload.capabilities,
        models: payload.models,
      });
    const put = (patch: Record<string, unknown>) =>
      app.inject({
        method: "PUT",
        url: "/api/provider-settings",
        payload: { providers: [patch] },
      });
    expect(
      (await put({ ...payload, connectionId: "unknown-id" })).statusCode,
    ).toBe(404);
    expect(
      (
        await put({
          ...payload,
          providerId: "openai",
          connectionId: connection.connectionId,
        })
      ).statusCode,
    ).toBe(400);
    const beforeKeys = await readFile(join(directory, ".env"), "utf8");
    const updated = await put({
      connectionId: connection.connectionId,
      baseUrl: connection.baseUrl,
      displayName: "Renamed relay",
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(await store.reload()).toContainEqual({
      ...connection,
      displayName: "Renamed relay",
    });
    expect(await readFile(join(directory, ".env"), "utf8")).toBe(beforeKeys);
    expect(
      store.getConnections().some((item) => item.connectionId === "unknown-id"),
    ).toBe(false);
    expect(fetchModels).not.toHaveBeenCalled();
    const existingReference = await app.inject(
      `/api/provider-settings/models?connectionId=${connection.connectionId}`,
    );
    expect(existingReference.statusCode).toBe(200);
    expect(fetchModels).toHaveBeenCalledWith(
      `${connection.baseUrl}/models`,
      expect.objectContaining({
        headers: { Authorization: `Bearer ${connection.apiKey}` },
      }),
    );
    const removed = await app.inject({
      method: "DELETE",
      url: `/api/provider-settings/${ids[0]}`,
    });
    expect(removed.statusCode).toBe(200);
    expect(
      (await store.reload())
        .filter((item) => ids.includes(item.connectionId))
        .map((item) => item.connectionId),
    ).toEqual([ids[1]]);
  });

  it("creates the requested ID once and rejects a different payload for the same ID", async () => {
    const connectionId = "conn-55555555-5555-4555-8555-555555555555";
    const payload = {
      connectionId,
      providerId: "relay",
      displayName: "Primary relay",
      protocol: "openai-image",
      baseUrl: "https://relay.test/v1",
      apiKey: "test-key-for-explicit-id",
      modelRules: { "gpt-image-2.6-flare": { category: "image" } },
      models: ["gpt-image-2.6-flare"],
    };
    const post = (body = payload) =>
      app.inject({
        method: "POST",
        url: "/api/provider-settings/connections",
        payload: body,
      });
    const [first, second] = await Promise.all([post(), post()]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 201]);
    for (const response of [first, second]) {
      expect(response.json().connection).toMatchObject({
        connectionId,
        hasKey: true,
      });
      expect(response.body).not.toContain(payload.apiKey);
    }
    expect(onChange).toHaveBeenCalledOnce();
    await store.reload();
    const config = await readFile(
      join(directory, "provider_connections.json"),
      "utf8",
    );
    const keys = await readFile(join(directory, ".env"), "utf8");
    expect((await post()).statusCode).toBe(200);
    for (const change of [
      { displayName: "Different relay" },
      { providerId: "other" },
      { apiKey: "different-key" },
    ]) {
      const conflict = await post({ ...payload, ...change });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.body).not.toContain(payload.apiKey);
    }
    expect(onChange).toHaveBeenCalledOnce();
    expect(
      await readFile(join(directory, "provider_connections.json"), "utf8"),
    ).toBe(config);
    expect(await readFile(join(directory, ".env"), "utf8")).toBe(keys);
    expect(
      store
        .getConnections()
        .filter((item) => item.connectionId === connectionId),
    ).toEqual([expect.objectContaining(payload)]);
    expect(fetchModels).not.toHaveBeenCalled();
  });

  it("rejects discovery without enabled connections with keys", async () => {
    await store.update([
      {
        connectionId: connection.connectionId,
        baseUrl: connection.baseUrl,
        clearApiKey: true,
      },
    ]);
    const response = await app.inject({
      method: "GET",
      url: "/api/provider-settings/models",
    });
    expect(response.statusCode).toBe(400);
    expect(fetchModels).not.toHaveBeenCalled();
  });

  it.each(["responses", "chat-completions", "openai-image", "gemini"])(
    "previews %s models without saved connections or persisting credentials",
    async (protocol) => {
      await store.deleteConnection(connection.connectionId);
      const files = ["provider_connections.json", ".env"];
      const before = await Promise.all(
        files.map((file) => readFile(join(directory, file), "utf8")),
      );
      fetchModels.mockResolvedValueOnce(
        protocol === "gemini"
          ? Response.json({
              models: [
                { name: "models/gemini-2.5-flash" },
                { name: "models/imagen-4" },
                { name: "models/imagen-4" },
              ],
            })
          : Response.json({
              data: [{ id: "gpt-4" }, { id: "flux-pro" }, { id: "gpt-4" }],
            }),
      );
      const response = await app.inject({
        method: "POST",
        url: "/api/provider-settings/models/preview",
        payload: {
          providerId: "preview",
          protocol,
          baseUrl: "https://preview.example.test/v1///",
          apiKey: " temporary-secret ",
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        total: 2,
        raw:
          protocol === "gemini"
            ? ["gemini-2.5-flash", "imagen-4"]
            : ["gpt-4", "flux-pro"],
        models: {
          chat: protocol === "gemini" ? ["gemini-2.5-flash"] : ["gpt-4"],
          image: protocol === "gemini" ? ["imagen-4"] : ["flux-pro"],
          video: [],
        },
        failures: [],
      });
      expect(fetchModels).toHaveBeenCalledOnce();
      expect(fetchModels).toHaveBeenCalledWith(
        `https://preview.example.test/${protocol === "gemini" ? "v1beta" : "v1"}/models`,
        expect.objectContaining({
          headers: {
            Authorization: "Bearer temporary-secret",
            ...(protocol === "gemini"
              ? { "x-goog-api-key": "temporary-secret" }
              : {}),
          },
          redirect: "error",
          signal: expect.any(AbortSignal),
        }),
      );
      expect(response.body).not.toContain("temporary-secret");
      expect(
        store
          .getConnections()
          .filter(
            (item) => !["ZHENZHEN", "runninghub"].includes(item.providerId),
          ),
      ).toEqual([]);
      expect(
        await Promise.all(
          files.map((file) => readFile(join(directory, file), "utf8")),
        ),
      ).toEqual(before);
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("previews the built-in DeepSeek catalog through its fixed endpoint", async () => {
    fetchModels.mockResolvedValueOnce(
      Response.json({ data: [{ id: "deepseek-flash" }] }),
    );
    const response = await app.inject({
      method: "POST",
      url: "/api/provider-settings/models/preview",
      payload: {
        providerId: "deepseek",
        protocol: "chat-completions",
        baseUrl: "https://api.deepseek.com",
        apiKey: "temporary-secret",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().raw).toEqual(["deepseek-flash"]);
    expect(fetchModels).toHaveBeenCalledWith(
      "https://api.deepseek.com/models",
      expect.objectContaining({
        headers: { Authorization: "Bearer temporary-secret" },
        redirect: "error",
      }),
    );
    expect(
      store
        .getConnections()
        .filter(
          (item) => !["ZHENZHEN", "runninghub"].includes(item.providerId),
        ),
    ).toEqual([connection]);
    expect(onChange).not.toHaveBeenCalled();
    expect(response.body).not.toContain("temporary-secret");
  });

  it("keeps custom DeepSeek relays on their configured model endpoint", async () => {
    fetchModels.mockResolvedValueOnce(
      Response.json({ data: [{ id: "deepseek-flash" }] }),
    );
    const response = await app.inject({
      method: "POST",
      url: "/api/provider-settings/models/preview",
      payload: {
        providerId: "deepseek",
        protocol: "responses",
        baseUrl: "https://relay.example.test/v1",
        apiKey: "temporary-secret",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(fetchModels).toHaveBeenCalledWith(
      "https://relay.example.test/v1/models",
      expect.objectContaining({
        headers: { Authorization: "Bearer temporary-secret" },
      }),
    );
    expect(
      store
        .getConnections()
        .filter(
          (item) => !["ZHENZHEN", "runninghub"].includes(item.providerId),
        ),
    ).toEqual([connection]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([
    { providerId: "bad.id" },
    { protocol: "unknown" },
    { baseUrl: "preview.example.test" },
    { baseUrl: "file:///tmp/models" },
    { baseUrl: "https://user:password@preview.example.test" },
    { baseUrl: "https://preview.example.test?api_key=secret" },
    { baseUrl: "https://preview.example.test#fragment" },
    { apiKey: " " },
    { apiKey: "secret\nheader" },
    { apiKey: "s".repeat(4097) },
    { connectionId: "unexpected" },
  ])(
    "rejects invalid temporary parameters (%j) without fetching",
    async (overrides) => {
      const response = await app.inject({
        method: "POST",
        url: "/api/provider-settings/models/preview",
        payload: {
          providerId: "preview",
          protocol: "responses",
          baseUrl: "https://preview.example.test",
          apiKey: "temporary-secret",
          ...overrides,
        },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().message).toBe("Invalid connection parameters.");
      expect(response.body).not.toContain("temporary-secret");
      expect(fetchModels).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("reports temporary upstream failures and empty results without saving", async () => {
    const payload = {
      providerId: "preview",
      protocol: "responses",
      baseUrl: "https://preview.example.test",
      apiKey: "temporary-secret",
    };
    fetchModels.mockResolvedValueOnce(
      new Response("temporary-secret", { status: 401 }),
    );
    const failed = await app.inject({
      method: "POST",
      url: "/api/provider-settings/models/preview",
      payload,
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.json().message).toBe("HTTP 401");
    expect(failed.body).not.toContain(payload.apiKey);

    fetchModels.mockResolvedValueOnce(Response.json({ data: [] }));
    const empty = await app.inject({
      method: "POST",
      url: "/api/provider-settings/models/preview",
      payload,
    });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({ total: 0, raw: [], failures: [] });
    expect(
      store
        .getConnections()
        .filter(
          (item) => !["ZHENZHEN", "runninghub"].includes(item.providerId),
        ),
    ).toEqual([connection]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("fetches only the requested connection, excluding siblings and other providers", async () => {
    const { connection: selected } = await store.createConnection({
      ...connection,
      connectionId: undefined,
      baseUrl: "https://selected.example.test/v1",
    });
    await store.createConnection({
      ...connection,
      connectionId: undefined,
      providerId: "other",
      baseUrl: "https://other.example.test/v1",
    });
    fetchModels.mockResolvedValueOnce(
      Response.json({ data: [{ id: "nano-banana-2.1" }] }),
    );
    const response = await app.inject({
      method: "GET",
      url: `/api/provider-settings/models?connectionId=%20${selected.connectionId}%20`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      total: 1,
      models: { chat: [], image: ["nano-banana-2.1"], video: [] },
      failures: [],
    });
    expect(fetchModels).toHaveBeenCalledOnce();
    expect(fetchModels).toHaveBeenCalledWith(
      "https://selected.example.test/v1/models",
      expect.any(Object),
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not fall back to other connections when the selected one is unavailable", async () => {
    const { connection: disabled } = await store.createConnection({
      ...connection,
      connectionId: undefined,
      enabled: false,
    });
    const {
      apiKey: _apiKey,
      connectionId: _connectionId,
      ...noKeySettings
    } = connection;
    const { connection: noKey } = await store.createConnection(noKeySettings);
    for (const connectionId of [
      "missing",
      disabled.connectionId,
      noKey.connectionId,
    ]) {
      const response = await app.inject({
        method: "GET",
        url: `/api/provider-settings/models?connectionId=${connectionId}`,
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().message).toMatch(/Connection not found/);
    }
    expect(fetchModels).not.toHaveBeenCalled();
  });

  it.each([
    "connectionId=",
    "connectionId=%20",
    "connectionId=chat-test&connectionId=second",
    "connectionId[]=chat-test",
  ])("rejects malformed discovery query %s without fetching", async (query) => {
    const response = await app.inject({
      method: "GET",
      url: `/api/provider-settings/models?${query}`,
    });
    expect(response.statusCode).toBe(400);
    expect(fetchModels).not.toHaveBeenCalled();
  });

  it("fetches in parallel, skips inactive connections, deduplicates and classifies without saving", async () => {
    await store.update([
      {
        connectionId: connection.connectionId,
        baseUrl: connection.baseUrl,
        models: [],
      },
    ]);
    await store.createConnection({
      ...connection,
      connectionId: undefined,
      baseUrl: "https://second.example.test",
    });
    const { connection: failed } = await store.createConnection({
      ...connection,
      connectionId: undefined,
      baseUrl: "https://failed.example.test/v1",
    });
    await store.createConnection({
      ...connection,
      connectionId: undefined,
      enabled: false,
    });
    const {
      apiKey: _apiKey,
      connectionId: _connectionId,
      ...noKeySettings
    } = connection;
    await store.createConnection(noKeySettings);
    const before = await readFile(
      join(directory, "provider_connections.json"),
      "utf8",
    );
    const complete: Array<() => void> = [];
    fetchModels.mockImplementation(
      (url) =>
        new Promise((resolve) => {
          complete.push(() =>
            resolve(
              String(url).includes("second")
                ? Response.json({
                    models: [
                      "gpt-4",
                      "flux-pro",
                      "sora-1.0",
                      "veo-3.1",
                      "runway-gen3",
                    ],
                  })
                : String(url).includes("failed")
                  ? new Response("provider-secret-key", { status: 403 })
                  : Response.json({
                      data: [
                        { id: " gpt-4 " },
                        { id: "claude-3.5-sonnet" },
                        { id: "gemini-2.5-flash" },
                        { id: "dall-e-3" },
                        { id: "stable-diffusion-xl" },
                        { id: "image-to-video" },
                        { id: "FLUX.1" },
                        { id: "unknown-model" },
                        { id: "" },
                        { id: 42 },
                        null,
                      ],
                    }),
            ),
          );
        }),
    );
    const pending = app.inject({
      method: "GET",
      url: "/api/provider-settings/models",
    });
    try {
      await vi.waitFor(() => expect(fetchModels).toHaveBeenCalledTimes(3));
    } finally {
      for (const resolve of complete) resolve();
    }
    const response = await pending;
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      total: 12,
      models: {
        chat: [
          "claude-3.5-sonnet",
          "gemini-2.5-flash",
          "gpt-4",
          "unknown-model",
        ],
        image: ["FLUX.1", "dall-e-3", "flux-pro", "stable-diffusion-xl"],
        video: ["image-to-video", "runway-gen3", "sora-1.0", "veo-3.1"],
      },
      failures: [{ connectionId: failed.connectionId, message: "HTTP 403" }],
    });
    expect(new Set(response.json().raw).size).toBe(12);
    expect(response.body).not.toContain(connection.apiKey);
    expect(fetchModels).toHaveBeenCalledWith(
      "https://second.example.test/v1/models",
      expect.objectContaining({
        headers: { Authorization: "Bearer provider-secret-key" },
        signal: expect.any(AbortSignal),
        redirect: "error",
      }),
    );
    expect(
      await readFile(join(directory, "provider_connections.json"), "utf8"),
    ).toBe(before);
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([
    ["https://api.example.test", "https://api.example.test/v1/models"],
    ["https://api.example.test/v1///", "https://api.example.test/v1/models"],
    [
      "https://api.example.test/proxy/v1",
      "https://api.example.test/proxy/v1/models",
    ],
  ])("normalizes the models endpoint for %s", async (baseUrl, expectedUrl) => {
    await store.update([{ connectionId: connection.connectionId, baseUrl }]);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/provider-settings/models",
        })
      ).statusCode,
    ).toBe(200);
    expect(fetchModels).toHaveBeenCalledWith(expectedUrl, expect.any(Object));
  });

  it.each([
    ["/v1", ""],
    ["/v1beta/", ""],
    ["/proxy/v1", "/proxy"],
  ])(
    "supports native Gemini lists from %s and strips model resource prefixes",
    async (suffix, prefix) => {
      await store.update([
        {
          connectionId: connection.connectionId,
          baseUrl: `https://gemini.example.test${suffix}`,
          protocol: "gemini",
        },
      ]);
      fetchModels.mockResolvedValueOnce(
        Response.json({
          models: [
            { name: "models/gemini-2.5-flash" },
            { name: "models/imagen-4" },
            { name: "models/nano-banana-2.1" },
          ],
        }),
      );
      const response = await app.inject({
        method: "GET",
        url: "/api/provider-settings/models",
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().raw).toEqual([
        "gemini-2.5-flash",
        "imagen-4",
        "nano-banana-2.1",
      ]);
      expect(response.json().models).toEqual({
        chat: ["gemini-2.5-flash"],
        image: ["imagen-4", "nano-banana-2.1"],
        video: [],
      });
      expect(fetchModels).toHaveBeenCalledWith(
        `https://gemini.example.test${prefix}/v1beta/models`,
        expect.objectContaining({
          headers: {
            Authorization: "Bearer provider-secret-key",
            "x-goog-api-key": "provider-secret-key",
          },
        }),
      );
    },
  );

  it("reports empty results separately from upstream failures", async () => {
    fetchModels.mockResolvedValueOnce(Response.json({ data: [] }));
    const empty = await app.inject({
      method: "GET",
      url: "/api/provider-settings/models",
    });
    expect(empty.statusCode).toBe(404);
    expect(empty.json().message).toMatch(/No models found/);
    fetchModels.mockResolvedValueOnce(
      Response.json({ error: "provider-secret-key" }, { status: 401 }),
    );
    const failed = await app.inject({
      method: "GET",
      url: "/api/provider-settings/models",
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.json().message).toContain("HTTP 401");
    expect(failed.body).not.toContain(connection.apiKey);
  });

  it.each([null, { unexpected: [] }, { data: "wrong" }])(
    "handles malformed upstream responses (%j)",
    async (body) => {
      fetchModels.mockResolvedValueOnce(Response.json(body));
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/provider-settings/models",
          })
        ).statusCode,
      ).toBe(502);
    },
  );

  it("follows Gemini catalog pages and preserves useful metadata without leaking credentials", async () => {
    await store.update([
      {
        connectionId: connection.connectionId,
        baseUrl: connection.baseUrl,
        protocol: "gemini",
      },
    ]);
    fetchModels.mockResolvedValueOnce(
      Response.json({
        models: [
          {
            name: "models/gemini-3.1-flash-image",
            inputTokenLimit: 32768,
            outputTokenLimit: 8192,
            supportedGenerationMethods: ["generateContent"],
            thinking: true,
            apiKey: "must-not-leak",
          },
        ],
        nextPageToken: "next+page",
      }),
    );
    fetchModels.mockResolvedValueOnce(
      Response.json({ models: [{ name: "models/gemini-2.5-flash" }] }),
    );
    const response = await app.inject({
      method: "GET",
      url: `/api/provider-settings/models?connectionId=${connection.connectionId}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().raw).toEqual([
      "gemini-3.1-flash-image",
      "gemini-2.5-flash",
    ]);
    expect(response.json().metadata).toEqual([
      {
        id: "gemini-3.1-flash-image",
        connectionId: connection.connectionId,
        inputTokenLimit: 32768,
        outputTokenLimit: 8192,
        supportedGenerationMethods: ["generateContent"],
        thinking: true,
      },
    ]);
    expect(fetchModels.mock.calls[1]?.[0]).toBe(
      "https://api.example.test/v1beta/models?pageToken=next%2Bpage",
    );
    expect(response.body).not.toContain("must-not-leak");
  });

  it("fails a catalog with repeated pagination tokens instead of hanging or showing partial success", async () => {
    await store.update([
      {
        connectionId: connection.connectionId,
        baseUrl: connection.baseUrl,
        protocol: "gemini",
      },
    ]);
    fetchModels.mockImplementation(async () =>
      Response.json({ models: [{ name: "models/a" }], nextPageToken: "same" }),
    );
    const response = await app.inject({
      method: "GET",
      url: `/api/provider-settings/models?connectionId=${connection.connectionId}`,
    });
    expect(response.statusCode).toBe(502);
    expect(response.json().message).toContain("pagination token");
    expect(fetchModels).toHaveBeenCalledTimes(2);
  });

  it("persists category and reference model overrides through discovery and reload", async () => {
    const patch = await app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: {
        providers: [
          {
            connectionId: connection.connectionId,
            baseUrl: connection.baseUrl,
            models: ["premium"],
            modelRules: {
              premium: { category: "image", baseModel: "gpt-image-2.6-flare" },
            },
          },
        ],
      },
    });
    expect(patch.statusCode).toBe(200);
    await store.reload();
    expect(store.getConnections()[0]?.modelRules).toEqual({
      premium: { category: "image", baseModel: "gpt-image-2.6-flare" },
    });
    fetchModels.mockResolvedValueOnce(
      Response.json({ data: [{ id: "premium" }] }),
    );
    const result = await app.inject({
      method: "GET",
      url: `/api/provider-settings/models?connectionId=${connection.connectionId}`,
    });
    expect(result.json().models.image).toEqual(["premium"]);
    const invalid = await app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: {
        providers: [
          {
            connectionId: connection.connectionId,
            baseUrl: connection.baseUrl,
            modelRules: { premium: { category: "wrong" } },
          },
        ],
      },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it("bounds requests to ten seconds and reports timeouts without exposing upstream errors", async () => {
    const signal = AbortSignal.abort(
      new DOMException("provider-secret-key", "TimeoutError"),
    );
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(signal);
    fetchModels.mockRejectedValueOnce(signal.reason);
    const response = await app.inject({
      method: "GET",
      url: "/api/provider-settings/models",
    });
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(response.statusCode).toBe(502);
    expect(response.json().message).toContain("timed out after 10 seconds");
    expect(response.body).not.toContain(connection.apiKey);
  });

  it("replaces models with the selected IDs, preserves settings and keys, persists and refreshes the runtime", async () => {
    const response = await app.inject({
      method: "PATCH",
      url: "/api/provider-settings/connections/chat-test",
      payload: { models: ["gpt-4", " gpt-4 ", "dall-e-3"] },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain(connection.apiKey);
    expect(response.json().providers[0].models).toEqual(["gpt-4", "dall-e-3"]);
    expect(
      store
        .getConnections()
        .filter(
          (item) => !["ZHENZHEN", "runninghub"].includes(item.providerId),
        ),
    ).toEqual([{ ...connection, models: ["gpt-4", "dall-e-3"] }]);
    expect(onChange).toHaveBeenCalledWith(store.getConnections());
    const reloaded = createRuntimeProviderConfigStore(directory);
    await reloaded.initialize([]);
    expect(reloaded.getConnections()).toEqual(store.getConnections());
    expect(
      await readFile(join(directory, "provider_connections.json"), "utf8"),
    ).not.toContain(connection.apiKey);
  });

  it.each([
    {},
    { models: [] },
    { models: "gpt-4" },
    { models: [1] },
    { models: [""] },
    { models: [" "] },
    { models: ["gpt-4"], apiKey: "replacement" },
  ])(
    "validates import payloads without changing config (%j)",
    async (payload) => {
      const response = await app.inject({
        method: "PATCH",
        url: "/api/provider-settings/connections/chat-test",
        payload,
      });
      expect(response.statusCode).toBe(400);
      expect(
        store
          .getConnections()
          .filter(
            (item) => !["ZHENZHEN", "runninghub"].includes(item.providerId),
          ),
      ).toEqual([connection]);
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("handles unknown connections and failed writes without reporting success", async () => {
    const missing = await app.inject({
      method: "PATCH",
      url: "/api/provider-settings/connections/missing",
      payload: { models: ["gpt-4"] },
    });
    expect(missing.statusCode).toBe(404);
    vi.spyOn(store, "update").mockRejectedValueOnce(new Error("write failed"));
    const failed = await app.inject({
      method: "PATCH",
      url: "/api/provider-settings/connections/chat-test",
      payload: { models: ["gpt-4"] },
    });
    expect(failed.statusCode).toBe(500);
    expect(failed.json().message).toBe("Failed to save models.");
    expect(
      store
        .getConnections()
        .filter(
          (item) => !["ZHENZHEN", "runninghub"].includes(item.providerId),
        ),
    ).toEqual([connection]);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("ZHENZHEN built-in settings", () => {
  let directory = "";
  let app: ReturnType<typeof Fastify>;
  let store: ReturnType<typeof createRuntimeProviderConfigStore>;
  const connection: ProviderConnection = {
    providerId: "ZHENZHEN",
    connectionId: "z-image",
    protocol: "openai-image",
    baseUrl: "https://api.seedance.nz/v1",
    capabilities: ["image"],
    apiKey: "existing-zhenzhen-key",
    models: ["zhenzhen-image-g-v2.6-sunburst"],
    enabled: true,
  };
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-zhenzhen-settings-"));
    store = createRuntimeProviderConfigStore(directory);
    await store.initialize([connection]);
    app = Fastify();
    await registerProviderSettingsRoutes(app, {
      auth: {
        authenticate: async () => ({
          id: "local",
          email: "local@test",
          accessToken: "local",
          userMetadata: {},
        }),
      },
      store,
      onChange: vi.fn(),
    });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  it("saves chat and video independently while keeping all three connections built in", async () => {
    const response = await app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: {
        providers: [
          {
            providerId: "ZHENZHEN",
            connectionId: "z-chat",
            baseUrl: connection.baseUrl,
            protocol: "chat-completions",
            capabilities: ["chat"],
            models: ["deepseek/deepseek-v4.1-flash"],
            enabled: true,
          },
          {
            providerId: "ZHENZHEN",
            connectionId: "z-video",
            baseUrl: connection.baseUrl,
            protocol: "openai-video",
            capabilities: ["video"],
            models: ["zhenzhen-video-gk-v15"],
            enabled: true,
          },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    const zhenzhen = response
      .json()
      .providers.filter(
        (p: { providerId: string }) => p.providerId === "ZHENZHEN",
      );
    expect(zhenzhen).toHaveLength(3);
    expect(
      zhenzhen.every(
        (item: { isBuiltin: boolean; hasKey: boolean }) =>
          item.isBuiltin && item.hasKey,
      ),
    ).toBe(true);
    expect(
      store.getConnections().find((item) => item.connectionId === "z-image"),
    ).toEqual(connection);
    for (const id of ["z-chat", "z-video"]) {
      expect(
        (
          await app.inject({
            method: "DELETE",
            url: `/api/provider-settings/${id}`,
          })
        ).statusCode,
      ).toBe(400);
    }
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/provider-settings/connections/z-chat",
          payload: { models: ["zhenzhen-video-gk-v15"] },
        })
      ).statusCode,
    ).toBe(400);
  });
  it("recognizes the existing connection with zero writes and masks its key", async () => {
    const files = ["provider_connections.json", ".env"];
    const before = await Promise.all(
      files.map((name) => readFile(join(directory, name), "utf8")),
    );
    const response = await app.inject({
      method: "GET",
      url: "/api/provider-settings",
    });
    expect(
      response
        .json()
        .providers.filter(
          (item: { connectionId: string }) => item.connectionId === "z-image",
        ),
    ).toMatchObject([
      {
        isBuiltin: true,
        connectionId: "z-image",
        models: connection.models,
        hasKey: true,
      },
    ]);
    expect(response.body).not.toContain(connection.apiKey);
    expect(
      await Promise.all(
        files.map((name) => readFile(join(directory, name), "utf8")),
      ),
    ).toEqual(before);
    expect(
      store.getConnections().filter((item) => item.connectionId === "z-image"),
    ).toEqual([connection]);
  });
  it.each([
    { providerId: "other" },
    { baseUrl: "https://other.test/v1" },
    { protocol: "gemini" },
    { capabilities: ["chat"] },
    { models: ["gpt-4"] },
    { webToolsEnabled: true },
  ])(
    "protects the built-in identity and image-only contract: %j",
    async (changes) => {
      const { apiKey: _key, ...settings } = connection;
      const response = await app.inject({
        method: "PUT",
        url: "/api/provider-settings",
        payload: { providers: [{ ...settings, ...changes }] },
      });
      expect(response.statusCode).toBe(400);
      expect(
        store
          .getConnections()
          .filter((item) => item.connectionId === "z-image"),
      ).toEqual([connection]);
    },
  );
  it("prevents deletion and non-image model imports", async () => {
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: "/api/provider-settings/z-image",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/api/provider-settings/connections/z-image",
          payload: { models: ["sora-2"] },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      store.getConnections().filter((item) => item.connectionId === "z-image"),
    ).toEqual([connection]);
  });
  it("preserves the old API-key variable through updates, reload, clearing and recreation", async () => {
    const saved = await app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: {
        providers: [
          {
            connectionId: "z-image",
            baseUrl: connection.baseUrl,
            enabled: false,
          },
        ],
      },
    });
    expect(saved.statusCode).toBe(200);
    await store.reload();
    expect(
      store.getConnections().filter((item) => item.connectionId === "z-image"),
    ).toEqual([{ ...connection, enabled: false }]);
    expect(await readFile(join(directory, ".env"), "utf8")).toContain(
      "ZORA_PROVIDER_ZHENZHEN_Z_IMAGE_API_KEY",
    );
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/api/provider-settings",
          payload: {
            providers: [
              {
                connectionId: "z-image",
                baseUrl: connection.baseUrl,
                clearApiKey: true,
                enabled: false,
              },
            ],
          },
        })
      ).statusCode,
    ).toBe(200);
    await store.reload();
    expect(
      store
        .getConnections()
        .filter((item) => item.connectionId === "z-image")[0]?.apiKey,
    ).toBeUndefined();
    expect(
      store
        .getConnections()
        .filter((item) => item.connectionId === "z-image")[0]?.models,
    ).toEqual(connection.models);
    expect(
      (
        await app.inject({ method: "GET", url: "/api/provider-settings" })
      ).json().providers[0],
    ).toMatchObject({ isBuiltin: true, hasKey: false });
    await store.deleteConnection("z-image");
    const recreated = await app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: { providers: [connection] },
    });
    expect(recreated.statusCode).toBe(200);
    expect(
      (await store.reload()).find((item) => item.connectionId === "z-image"),
    ).toEqual(connection);
  });
  it("discovers chat, image and video models using the saved key while disabled", async () => {
    await store.update([
      { connectionId: "z-image", baseUrl: connection.baseUrl, enabled: false },
    ]);
    const fetchImpl = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          { id: "zhenzhen-image-g-v2.6-flare" },
          { id: "zhenzhen-image-nb-2.1" },
          { id: "gpt-4" },
          { id: "sora-2" },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchImpl);
    const response = await app.inject({
      method: "GET",
      url: "/api/provider-settings/models?connectionId=z-image",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().models).toEqual({
      chat: ["gpt-4"],
      image: ["zhenzhen-image-g-v2.6-flare", "zhenzhen-image-nb-2.1"],
      video: ["sora-2"],
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.seedance.nz/v1/models",
      expect.objectContaining({
        headers: { Authorization: `Bearer ${connection.apiKey}` },
      }),
    );
    expect(
      store
        .getConnections()
        .filter((item) => item.connectionId === "z-image")[0]?.models,
    ).toEqual(connection.models);
  });
});

it("creates, updates and redacts image-search connections and skips model discovery", async () => {
  const directory = await mkdtemp(
    join(tmpdir(), "zora-search-settings-route-"),
  );
  const app = Fastify();
  try {
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([]);
    await registerProviderSettingsRoutes(app, {
      store,
      onChange: vi.fn(),
      auth: {
        authenticate: async () => ({
          id: "user",
          email: "user@example.test",
          accessToken: "token",
          userMetadata: {},
        }),
      },
    });
    const baseUrl = "https://provider.test";
    const created = await app.inject({
      method: "POST",
      url: "/api/provider-settings/connections",
      payload: {
        providerId: "pictures",
        protocol: "image-search",
        baseUrl,
        apiKey: "synthetic-secret-fixture",
        imageSearchConfig: { engine: "serper" },
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.body).not.toContain("synthetic-secret-fixture");
    const item = store
      .getConnections()
      .find(({ providerId }) => providerId === "pictures");
    expect(item).toMatchObject({
      capabilities: ["search"],
      imageSearchConfig: { engine: "serper", priority: 100 },
    });
    const connectionId = item?.connectionId;
    const updated = await app.inject({
      method: "PUT",
      url: "/api/provider-settings",
      payload: {
        providers: [
          {
            connectionId,
            baseUrl,
            imageSearchConfig: { engine: "serper", priority: 12 },
          },
        ],
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.body).not.toContain("synthetic-secret-fixture");
    const changed = await app.inject({
      method: "POST",
      url: "/api/provider-settings/test-connection",
      payload: { connectionId, imageSearchConfig: { engine: "tavily" } },
    });
    expect(changed.statusCode).toBe(400);
    expect(changed.json().message).toContain("重新输入 API Key");
    const discovery = await app.inject({
      url: `/api/provider-settings/models?connectionId=${connectionId}`,
    });
    expect(discovery.statusCode).toBe(404);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
