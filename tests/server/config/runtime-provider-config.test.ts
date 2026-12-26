import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createRuntimeProviderConfigStore } from "../../../apps/server/src/config/runtime-provider-config.js";
import { structuredLogger } from "../../../apps/server/src/utils/structured-logger.js";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, randomUUID: vi.fn(actual.randomUUID) };
});

describe("runtime provider config store", () => {
  let directory: string;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("reads legacy provider keys and removes them on clear", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-provider-compat-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([]);
    const { connection } = await store.createConnection({
      providerId: "compat",
      protocol: "chat-completions",
      baseUrl: "https://provider.example/v1",
      capabilities: ["chat"],
      models: ["model"],
      enabled: true,
      apiKey: "legacy-secret",
    });
    const envPath = join(directory, ".env");
    const zoraEnv = await readFile(envPath, "utf8");
    await writeFile(envPath, zoraEnv.replaceAll("ZORA_", "LOOMIC_"));
    await store.reload();
    expect(
      store
        .getConnections()
        .find((item) => item.connectionId === connection.connectionId)?.apiKey,
    ).toBe("legacy-secret");
    await store.update([
      {
        connectionId: connection.connectionId,
        baseUrl: connection.baseUrl,
        clearApiKey: true,
      },
    ]);
    expect(await readFile(envPath, "utf8")).not.toContain(
      "LOOMIC_PROVIDER_COMPAT",
    );
  });

  it("inherits a legacy-only ZHENZHEN image key and clears it on rotation and removal", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-provider-key-source-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([
      {
        providerId: "ZHENZHEN",
        connectionId: "z-image",
        protocol: "openai-image",
        baseUrl: "https://api.seedance.nz/v1",
        capabilities: ["image"],
        models: ["zhenzhen-image-g-v2.6-flare"],
        apiKey: "fixture-key",
        enabled: true,
      },
    ]);
    const envFile = join(directory, ".env");
    await writeFile(
      envFile,
      "LOOMIC_PROVIDER_ZHENZHEN_Z_IMAGE_API_KEY=fixture-key\n",
    );
    const reloaded = await store.reload();
    expect(
      reloaded
        .filter((item) => item.providerId === "ZHENZHEN")
        .map((item) => item.apiKey),
    ).toEqual(["fixture-key", "fixture-key", "fixture-key"]);
    await writeFile(
      envFile,
      "LOOMIC_PROVIDER_ZHENZHEN_Z_IMAGE_API_KEY=fixture-key\nZORA_PROVIDER_ZHENZHEN_Z_IMAGE_API_KEY=preferred-key\n",
    );
    expect(
      (await store.reload())
        .filter((item) => item.providerId === "ZHENZHEN")
        .every((item) => item.apiKey === "preferred-key"),
    ).toBe(true);
    await writeFile(
      envFile,
      "LOOMIC_PROVIDER_ZHENZHEN_Z_IMAGE_API_KEY=fixture-key\n",
    );
    await store.reload();
    await store.update([
      {
        connectionId: "z-chat",
        baseUrl: "https://api.seedance.nz/v1",
        apiKey: "rotated-fixture",
      },
    ]);
    expect(
      (await store.reload())
        .filter((item) => item.providerId === "ZHENZHEN")
        .every((item) => item.apiKey === "rotated-fixture"),
    ).toBe(true);
    expect(await readFile(envFile, "utf8")).not.toContain(
      "LOOMIC_PROVIDER_ZHENZHEN_Z_IMAGE_API_KEY",
    );
    await store.update([
      {
        connectionId: "z-image",
        baseUrl: "https://api.seedance.nz/v1",
        clearApiKey: true,
      },
    ]);
    expect(
      (await store.reload())
        .filter((item) => item.providerId === "ZHENZHEN")
        .every((item) => !item.apiKey),
    ).toBe(true);
    expect(await readFile(envFile, "utf8")).not.toMatch(
      /(?:LOOMIC|ZORA)_PROVIDER_ZHENZHEN_.*_API_KEY/,
    );
  });

  it("stores proxy credentials in the protected env file and reloads managed global settings", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-provider-proxy-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([]);
    const initial = store.getGlobalOutboundProxy();
    expect(initial).toEqual({ managed: false, enabled: false });
    await store.createConnection({
      providerId: "proxy-test",
      newProvider: true,
      connectionId: `conn-${randomUUID()}`,
      protocol: "chat-completions",
      baseUrl: "https://provider.example/v1",
      capabilities: ["chat"],
      models: ["example-model"],
      enabled: true,
      proxy: {
        mode: "custom",
        url: "http://proxy-user:proxy-secret@127.0.0.1:7897",
      },
    });
    const connections = await readFile(
      join(directory, "provider_connections.json"),
      "utf8",
    );
    const env = await readFile(join(directory, ".env"), "utf8");
    expect(connections).not.toContain("proxy-secret");
    expect(env).toContain("proxy-user:proxy-secret@127.0.0.1:7897");
    expect((await stat(join(directory, ".env"))).mode & 0o777).toBe(0o600);
    await store.setGlobalOutboundProxy({
      enabled: true,
      url: "http://global-user:global-secret@127.0.0.1:7898",
    });
    const file = await readFile(join(directory, "outbound_proxy.json"), "utf8");
    expect(file).not.toContain("global-secret");
    expect(await stat(join(directory, ".env"))).toMatchObject({
      mode: expect.any(Number),
    });
    await store.reload();
    expect(store.getGlobalOutboundProxy()).toMatchObject({
      managed: true,
      enabled: true,
      url: "http://global-user:global-secret@127.0.0.1:7898/",
      hasAuth: true,
    });
  });

  it("restores the env file and proxy state when the global proxy write fails", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-global-proxy-rollback-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([]);
    await store.setGlobalOutboundProxy({
      enabled: true,
      url: "http://old:secret@127.0.0.1:7898",
    });
    const before = store.getGlobalOutboundProxy();
    const envFile = join(directory, ".env");
    const proxyFile = join(directory, "outbound_proxy.json");
    const beforeEnv = await readFile(envFile, "utf8");
    const beforeProxy = await readFile(proxyFile, "utf8");
    const rename = fs.rename;
    const mock = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === proxyFile) throw new Error("Fixture proxy write failure");
      return rename(from, to);
    });
    try {
      await expect(
        store.setGlobalOutboundProxy({
          enabled: true,
          url: "http://new:secret@127.0.0.1:7899",
        }),
      ).rejects.toThrow("Fixture proxy write failure");
      expect(store.getGlobalOutboundProxy()).toEqual(before);
      expect(await readFile(envFile, "utf8")).toBe(beforeEnv);
      expect((await stat(envFile)).mode & 0o777).toBe(0o600);
      expect(await readFile(proxyFile, "utf8")).toBe(beforeProxy);
    } finally {
      mock.mockRestore();
    }
    await store.reload();
    expect(store.getGlobalOutboundProxy()).toEqual(before);
  });

  it("keeps proxy credentials bound to the committed public target during reload", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-proxy-snapshot-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([]);
    const { connection } = await store.createConnection({
      providerId: "fixture",
      protocol: "chat-completions",
      baseUrl: "https://provider.example/v1",
      capabilities: ["chat"],
      models: [],
      enabled: true,
      proxy: { mode: "custom", url: "http://user:old@127.0.0.1:7897" },
    });
    await store.setGlobalOutboundProxy({
      enabled: true,
      url: "http://user:old@127.0.0.1:7898",
    });
    const envFile = join(directory, ".env");
    const env = await readFile(envFile, "utf8");
    await writeFile(
      envFile,
      env
        .replaceAll("user:old@127.0.0.1:7897", "user:new@127.0.0.1:7907")
        .replaceAll("user:old@127.0.0.1:7898", "user:new@127.0.0.1:7908"),
    );
    await store.reload();
    expect(
      store
        .getConnections()
        .find((c) => c.connectionId === connection.connectionId)?.proxy?.url,
    ).toBe("http://127.0.0.1:7897");
    expect(store.getGlobalOutboundProxy().url).toBe("http://127.0.0.1:7898");
    await writeFile(envFile, env);
    await store.reload();
    expect(
      store
        .getConnections()
        .find((c) => c.connectionId === connection.connectionId)?.proxy?.url,
    ).toContain("user:old@");
    expect(store.getGlobalOutboundProxy().url).toContain("user:old@");
  });

  it("keeps settings for unavailable protocols without activating them", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-unknown-protocol-"));
    const initial = createRuntimeProviderConfigStore(directory);
    const connection = {
      providerId: "example",
      connectionId: "example",
      protocol: "chat-completions" as const,
      baseUrl: "https://example.test/v1",
      capabilities: ["chat" as const],
      models: ["example-model"],
      enabled: true,
      apiKey: "example-private-key",
    };
    await initial.initialize([connection]);
    const configPath = join(directory, "provider_connections.json");
    const original = await readFile(configPath, "utf8");
    const unavailable = original.replace(
      "chat-completions",
      "missing-addon-protocol",
    );
    await writeFile(configPath, unavailable);

    const warn = vi
      .spyOn(structuredLogger, "warn")
      .mockImplementation(() => {});
    const restarted = createRuntimeProviderConfigStore(directory);
    await restarted.initialize([]);
    expect(await readFile(configPath, "utf8")).toBe(unavailable);
    const dormant = restarted
      .getConnections()
      .find((item) => item.connectionId === "example");
    expect(dormant).toMatchObject({
      ...connection,
      protocol: "missing-addon-protocol",
    });
    expect(dormant).toBeDefined();
    if (!dormant) return;
    expect(restarted.isConnectionEnabled(dormant)).toBe(false);
    expect(restarted.getActiveConnections()).not.toContainEqual(dormant);
    expect(restarted.getActiveConnections(true)).not.toContainEqual(dormant);
    expect(warn).toHaveBeenCalledWith(
      "provider_connection_unknown_protocol_disabled",
      expect.objectContaining({ connectionId: "example" }),
    );
    await restarted.createConnection({
      ...connection,
      connectionId: undefined,
    });
    expect(restarted.getConnections()).toContainEqual(dormant);
    await expect(
      restarted.update([{ ...connection, protocol: "missing-addon-protocol" }]),
    ).rejects.toThrow("Invalid provider settings");

    const restored = (await readFile(configPath, "utf8")).replace(
      "missing-addon-protocol",
      "chat-completions",
    );
    await writeFile(configPath, restored);
    await restarted.reload();
    expect(restarted.getActiveConnections()).toContainEqual(connection);
  });

  it("defaults plugins on and persists the master switch without rewriting connections or keys", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-addon-settings-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([
      {
        providerId: "ZHENZHEN",
        connectionId: "z-video",
        protocol: "openai-video",
        baseUrl: "https://api.seedance.nz/v1",
        capabilities: ["video"],
        models: ["MiniMax-H3"],
        apiKey: "saved-private-key",
        enabled: true,
      },
    ]);
    const beforeConnections = await readFile(
      join(directory, "provider_connections.json"),
      "utf8",
    );
    const beforeKeys = await readFile(join(directory, ".env"), "utf8");
    expect(store.isAddonEnabled("zhenzhen")).toBe(true);
    expect(store.getActiveConnections()).toHaveLength(1);
    await store.setAddonEnabled("zhenzhen", false);
    expect(store.getActiveConnections()).toEqual([]);
    expect(store.getActiveConnections(true)).toMatchObject([
      { connectionId: "z-video", apiKey: "saved-private-key" },
    ]);
    const restarted = createRuntimeProviderConfigStore(directory);
    await restarted.initialize([]);
    expect(restarted.isAddonEnabled("zhenzhen")).toBe(false);
    expect(restarted.getActiveConnections()).toEqual([]);
    await restarted.setAddonEnabled("zhenzhen", true);
    await store.reload();
    expect(store.getActiveConnections()).toEqual(
      restarted.getActiveConnections(),
    );
    expect(store.getActiveConnections()).toHaveLength(1);
    expect(
      await readFile(join(directory, "provider_connections.json"), "utf8"),
    ).toBe(beforeConnections);
    expect(await readFile(join(directory, ".env"), "utf8")).toBe(beforeKeys);
    await expect(
      store.setAddonEnabled("missing-plugin", false),
    ).rejects.toThrow("Invalid add-on settings");
    await expect(
      store.setAddonEnabled("zhenzhen", "false" as never),
    ).rejects.toThrow("Invalid add-on settings");
  });

  it("migrates ZHENZHEN idempotently, preserves images and shares key rotation and clearing", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-zhenzhen-migration-"));
    const store = createRuntimeProviderConfigStore(directory);
    const image = {
      providerId: "ZHENZHEN",
      connectionId: "z-image",
      protocol: "openai-image" as const,
      baseUrl: "https://api.seedance.nz/v1",
      capabilities: ["image" as const],
      models: ["zhenzhen-image-g-v2.6-flare"],
      apiKey: "original-key",
      enabled: true,
    };
    await store.initialize([image]);
    expect(
      store.getConnections().filter((c) => c.providerId === "ZHENZHEN"),
    ).toHaveLength(3);
    expect(store.getConnections()[0]).toEqual(image);
    expect(
      store
        .getConnections()
        .filter((c) => c.providerId === "ZHENZHEN")
        .slice(1),
    ).toMatchObject([
      {
        connectionId: "z-chat",
        protocol: "chat-completions",
        enabled: false,
        apiKey: "original-key",
      },
      {
        connectionId: "z-video",
        protocol: "openai-video",
        enabled: false,
        apiKey: "original-key",
      },
    ]);
    const before = await readFile(
      join(directory, "provider_connections.json"),
      "utf8",
    );
    const restarted = createRuntimeProviderConfigStore(directory);
    await restarted.initialize([]);
    expect(
      await readFile(join(directory, "provider_connections.json"), "utf8"),
    ).toBe(before);
    await restarted.update([
      {
        connectionId: "z-chat",
        baseUrl: image.baseUrl,
        models: ["zhenzhen/gk-4.6"],
        enabled: true,
        apiKey: "rotated-key",
      },
    ]);
    expect(
      (await restarted.reload())
        .filter((c) => c.providerId === "ZHENZHEN")
        .every((connection) => connection.apiKey === "rotated-key"),
    ).toBe(true);
    await restarted.update([
      { connectionId: "z-image", baseUrl: image.baseUrl, clearApiKey: true },
    ]);
    expect(
      (await restarted.reload())
        .filter((c) => c.providerId === "ZHENZHEN")
        .every((connection) => !connection.apiKey && !connection.enabled),
    ).toBe(true);
    expect(restarted.getConnections()[0]?.models).toEqual(image.models);
    expect(
      restarted.getConnections().find((c) => c.connectionId === "z-chat")
        ?.models,
    ).toEqual(["zhenzhen/gk-4.6"]);
    expect(
      await readFile(join(directory, "provider_connections.json"), "utf8"),
    ).not.toContain("rotated-key");
  });

  it("round-trips mixed models and API capabilities including video", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-mixed-provider-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([]);
    const { connection: created } = await store.createConnection({
      providerId: "openai",
      protocol: "chat-completions",
      baseUrl: "https://api.example.test/v1",
      apiKey: "mixed-secret",
      capabilities: ["chat", "image", "video"],
      models: ["gpt-4", "dall-e-3", "sora-2"],
      webToolsEnabled: true,
      modelContexts: {
        "gpt-4": { contextWindow: 256000, maxOutputTokens: 8192 },
      },
    });
    const reloaded = await store.reload();
    expect(
      reloaded.find(
        (connection) => connection.connectionId === created.connectionId,
      ),
    ).toMatchObject({
      protocol: "chat-completions",
      capabilities: ["chat", "image", "video"],
      models: ["gpt-4", "dall-e-3", "sora-2"],
      apiKey: "mixed-secret",
      enabled: true,
      webToolsEnabled: true,
      modelContexts: {
        "gpt-4": { contextWindow: 256000, maxOutputTokens: 8192 },
      },
    });
    expect(
      await readFile(join(directory, "provider_connections.json"), "utf8"),
    ).not.toContain("mixed-secret");
    await expect(
      store.update([
        {
          connectionId: created.connectionId,
          baseUrl: "https://api.example.test/v1",
          capabilities: ["audio"] as never,
        },
      ]),
    ).rejects.toThrow("Invalid provider settings");
    await expect(
      store.update([
        {
          connectionId: created.connectionId,
          baseUrl: "https://api.example.test/v1",
          modelContexts: { "gpt-4": { contextWindow: -1 } },
        },
      ]),
    ).rejects.toThrow("Invalid provider settings");
    await store.update([
      {
        connectionId: created.connectionId,
        baseUrl: "https://api.example.test/v1",
        modelContexts: {},
      },
    ]);
    expect(
      (await store.reload()).find(
        (connection) => connection.connectionId === created.connectionId,
      )?.modelContexts,
    ).toEqual({});
  });

  it("keeps API keys out of JSON and reloads them from a private env file", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-provider-settings-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([
      {
        providerId: "change2pro",
        connectionId: "image-openai",
        protocol: "openai-image",
        apiKey: "initial-secret",
        baseUrl: "https://api.example.test/v1",
        capabilities: ["image"],
        models: ["gpt-image-test"],
        enabled: true,
      },
    ]);

    await store.update([
      {
        connectionId: "image-openai",
        baseUrl: "https://images.example.test/v1",
        apiKey: "rotated-secret",
      },
    ]);
    const json = await readFile(
      join(directory, "provider_connections.json"),
      "utf8",
    );
    const env = await readFile(join(directory, ".env"), "utf8");
    const permissions = await stat(join(directory, ".env"));
    const restartedStore = createRuntimeProviderConfigStore(directory);
    await restartedStore.initialize([]);

    expect(json).not.toContain("rotated-secret");
    expect(env).toContain("rotated-secret");
    expect(permissions.mode & 0o777).toBe(0o600);
    expect(restartedStore.getActiveConnections()).toMatchObject([
      {
        connectionId: "image-openai",
        apiKey: "rotated-secret",
        baseUrl: "https://images.example.test/v1",
      },
    ]);
  });

  it("keeps a web-tools-only connection available when chat is disabled", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-web-tools-only-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([
      {
        providerId: "deepseek",
        connectionId: "deepseek-official",
        protocol: "responses",
        apiKey: "deepseek-secret",
        baseUrl: "https://api.deepseek.com",
        capabilities: ["chat"],
        models: [],
        enabled: false,
        webToolsEnabled: true,
      },
    ]);

    expect(store.getActiveConnections()).toMatchObject([
      {
        connectionId: "deepseek-official",
        enabled: false,
        webToolsEnabled: true,
        apiKey: "deepseek-secret",
      },
    ]);
  });

  it("restores keys after a config write fails and allows retry", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-provider-settings-retry-"));
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([]);
    const before = store.getConnections();
    const configFile = join(directory, "provider_connections.json");
    const envFile = join(directory, ".env");
    const beforeEnv = await readFile(envFile, "utf8");
    const beforeConfig = await readFile(configFile, "utf8");
    const rename = fs.rename;
    const mock = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === configFile) throw new Error("Fixture config write failure");
      return rename(from, to);
    });
    const input = {
      providerId: "relay",
      connectionId: "conn-33333333-3333-4333-8333-333333333333",
      protocol: "responses",
      baseUrl: "https://relay.test/v1",
      apiKey: "fixture-private-key",
    };
    await expect(store.createConnection(input)).rejects.toThrow(
      "Fixture config write failure",
    );
    expect(store.getConnections()).toEqual(before);
    expect(await readFile(configFile, "utf8")).toBe(beforeConfig);
    expect(await readFile(envFile, "utf8")).toBe(beforeEnv);
    mock.mockRestore();
    const { connection, created } = await store.createConnection(input);
    expect(created).toBe(true);
    expect(connection.connectionId).toBe(input.connectionId);
    expect(await store.reload()).toContainEqual(connection);
  });

  it("checks persisted IDs, retries allocation and preserves concurrent writes across restart", async () => {
    directory = await mkdtemp(join(tmpdir(), "zora-provider-settings-crud-"));
    const collidingId = "11111111-1111-4111-8111-111111111111";
    const reservedEnvId = "22222222-2222-4222-8222-222222222222";
    const reservedEnvKey = `LOOMIC_PROVIDER_OPENAI_CONN_${reservedEnvId.toUpperCase().replaceAll("-", "_")}_API_KEY`;
    const store = createRuntimeProviderConfigStore(directory);
    const input = {
      providerId: "openai",
      displayName: "Image relay",
      protocol: "openai-image",
      baseUrl: "https://api.openai.example/v1",
      capabilities: ["image" as const],
      models: ["gpt-image-2.6-flare"],
      enabled: true,
      apiKey: "openai-secret",
    };
    await store.initialize([{ ...input, connectionId: `conn-${collidingId}` }]);
    const envFile = join(directory, ".env");
    await writeFile(
      envFile,
      `${await readFile(envFile, "utf8")}
${reservedEnvKey}=reserved
`,
    );
    await expect(
      store.createConnection({
        ...input,
        connectionId: `conn-${reservedEnvId}`,
      }),
    ).rejects.toThrow("Connection ID is already in use");
    const uuid = vi.mocked(randomUUID);
    for (let attempt = 0; attempt < 5; attempt++)
      uuid.mockReturnValueOnce(collidingId);
    uuid.mockReturnValueOnce(collidingId).mockReturnValueOnce(reservedEnvId);
    const [rejected, first, second] = await Promise.allSettled([
      store.createConnection(input),
      store.createConnection(input),
      store.createConnection({ ...input, apiKey: "second-secret" }),
    ]);
    expect(rejected.status === "rejected" && rejected.reason.message).toMatch(
      /Try again/,
    );
    if (first.status !== "fulfilled" || second.status !== "fulfilled")
      throw new Error("Concurrent create failed");
    const id = first.value.connection.connectionId;
    expect(
      new Set([
        id,
        second.value.connection.connectionId,
        `conn-${collidingId}`,
        `conn-${reservedEnvId}`,
      ]).size,
    ).toBe(4);
    const restarted = createRuntimeProviderConfigStore(directory);
    await restarted.initialize([]);
    expect(restarted.getActiveConnections()).toEqual(
      expect.arrayContaining([first.value.connection, second.value.connection]),
    );
    expect(await readFile(envFile, "utf8")).toContain(
      `${reservedEnvKey}=reserved`,
    );
    await restarted.deleteConnection(id);
    const keys = await readFile(envFile, "utf8");
    expect(keys).not.toContain(id.toUpperCase().replaceAll("-", "_"));
    expect(keys).toContain("second-secret");
  });

  it("treats an identical new-provider replay as idempotent", async () => {
    directory = await mkdtemp(
      join(tmpdir(), "zora-provider-settings-idempotent-"),
    );
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([]);
    const input = {
      providerId: "replay-relay",
      connectionId: "conn-33333333-3333-4333-8333-333333333333",
      newProvider: true,
      protocol: "responses" as const,
      baseUrl: "https://relay.test/v1",
      capabilities: ["chat" as const],
      models: ["relay-model"],
      enabled: true,
      apiKey: "fixture-key",
    };
    const first = await store.createConnection(input);
    const second = await store.createConnection(input);
    expect(first.created).toBe(true);
    expect(second).toEqual({ connection: first.connection, created: false });
  });
});

it("persists image-search settings without requiring models and stores keys in dotenv", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zora-image-search-config-"));
  try {
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([]);
    const { connection } = await store.createConnection({
      providerId: "pictures",
      protocol: "image-search",
      baseUrl: "https://tavily.test",
      apiKey: "synthetic-search-fixture-key",
      imageSearchConfig: {
        engine: "tavily",
        priority: 10,
        safeSearch: "strict",
      },
    });
    expect(connection).toMatchObject({ capabilities: ["search"], models: [] });
    expect(await store.reload()).toContainEqual(connection);
    expect(store.getActiveConnections()).toContainEqual(connection);
    expect(await readFile(join(directory, ".env"), "utf8")).toMatch(
      /ZORA_PROVIDER_PICTURES_.*="synthetic-search-fixture-key"/,
    );
    expect(
      await readFile(join(directory, "provider_connections.json"), "utf8"),
    ).not.toContain("synthetic-search-fixture-key");
    await expect(
      store.update([
        {
          connectionId: connection.connectionId,
          baseUrl: connection.baseUrl,
          imageSearchConfig: {
            engine: "serper",
            priority: 1,
            safeSearch: "off",
          },
        },
      ]),
    ).rejects.toThrow("API key");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("loads both supported search connections alongside retired rows without migrating them", async () => {
  const directory = await mkdtemp(
    join(tmpdir(), "zora-retired-search-config-"),
  );
  try {
    const store = createRuntimeProviderConfigStore(directory);
    await store.initialize([]);
    for (const engine of ["serper", "tavily"] as const) {
      await store.createConnection({
        providerId: "image-search",
        connectionId: engine,
        protocol: "image-search",
        baseUrl: `https://${engine}.test`,
        apiKey: `fixture-${engine}-key`,
        imageSearchConfig: { engine, priority: 100, safeSearch: "moderate" },
      });
    }

    const configPath = join(directory, "provider_connections.json");
    const envPath = join(directory, ".env");
    const rows = JSON.parse(await readFile(configPath, "utf8"));
    const otherRows = rows.slice(0, -2);
    const [serper, tavily] = rows.slice(-2);
    const retired = ["retired-search-a", "retired-search-b"].map((engine) => ({
      ...serper,
      connectionId: engine,
      baseUrl: `https://${engine}.test`,
      imageSearchConfig: { ...serper.imageSearchConfig, engine },
    }));
    const config = JSON.stringify([
      ...otherRows,
      retired[0],
      serper,
      retired[1],
      tavily,
    ]);
    const retiredKey =
      'ZORA_PROVIDER_IMAGE_SEARCH_RETIRED_SEARCH_A_API_KEY="fixture-retired-key"';
    const env = `${await readFile(envPath, "utf8")}\n${retiredKey}\n`;
    await writeFile(configPath, config);
    await writeFile(envPath, env);

    const restarted = createRuntimeProviderConfigStore(directory);
    const supported = ["serper", "tavily"].map((engine) =>
      expect.objectContaining({
        connectionId: engine,
        apiKey: `fixture-${engine}-key`,
        imageSearchConfig: expect.objectContaining({ engine }),
      }),
    );
    expect(await restarted.inspectActiveConnections([])).toEqual(supported);
    const expectedIds = [...otherRows, serper, tavily].map(
      ({ connectionId }) => connectionId,
    );
    expect(
      (await restarted.initialize([])).map((row) => row.connectionId),
    ).toEqual(expectedIds);
    expect((await restarted.reload()).map((row) => row.connectionId)).toEqual(
      expectedIds,
    );
    expect(restarted.getActiveConnections()).toEqual(supported);
    expect(await readFile(configPath, "utf8")).toBe(config);
    expect(await readFile(envPath, "utf8")).toBe(env);

    await restarted.update([
      {
        connectionId: "serper",
        baseUrl: serper.baseUrl,
        imageSearchConfig: {
          engine: "serper",
          priority: 20,
          safeSearch: "strict",
        },
      },
    ]);
    expect(JSON.parse(await readFile(configPath, "utf8"))).toEqual([
      ...otherRows,
      {
        ...serper,
        imageSearchConfig: {
          engine: "serper",
          priority: 20,
          safeSearch: "strict",
        },
      },
      tavily,
      ...retired,
    ]);
    await restarted.reload();
    expect(restarted.getActiveConnections()).toEqual(supported);
    expect(await readFile(envPath, "utf8")).toContain(retiredKey);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
