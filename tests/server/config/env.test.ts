import { describe, expect, it } from "vitest";

import {
  DEFAULT_AGENT_MODEL,
  loadServerEnv,
  resolveDefaultAgentModel,
} from "../../../apps/server/src/config/env.js";

describe("loadServerEnv AI routes", () => {
  it("chooses the first chat model rather than the first model or API capability", () => {
    expect(
      resolveDefaultAgentModel({
        providerConnections: [
          {
            providerId: "openai",
            connectionId: "mixed",
            protocol: "responses",
            baseUrl: "https://api.example.test/v1",
            apiKey: "key",
            capabilities: ["image"],
            models: ["dall-e-3", "sora-2", "gpt-4"],
            enabled: true,
          },
        ],
      }),
    ).toBe("openai/mixed:gpt-4");
  });

  it("does not select disabled, keyless or media-only connections for chat", () => {
    const base = {
      providerId: "openai",
      connectionId: "mixed",
      protocol: "responses" as const,
      baseUrl: "https://api.example.test/v1",
      apiKey: "key",
      capabilities: ["chat" as const],
      models: ["gpt-4"],
      enabled: true,
    };
    expect(
      resolveDefaultAgentModel({
        providerConnections: [
          { ...base, enabled: false },
          { ...base, apiKey: "" },
          { ...base, models: ["dall-e-3", "sora-2"] },
          { ...base, models: [] },
        ],
      }),
    ).toBe(DEFAULT_AGENT_MODEL);
  });

  it("keeps manual cleanup disabled unless a server-only token is configured", () => {
    expect(loadServerEnv({}, {}).adminCleanupToken).toBeUndefined();
    expect(
      loadServerEnv(
        {},
        { LOOMIC_ADMIN_CLEANUP_TOKEN: "  maintenance-secret  " },
      ).adminCleanupToken,
    ).toBe("maintenance-secret");
    expect(
      loadServerEnv(
        { adminCleanupToken: "override" },
        { LOOMIC_ADMIN_CLEANUP_TOKEN: "env" },
      ).adminCleanupToken,
    ).toBe("override");
  });

  it("parses local single-user settings without removing provider routes", () => {
    const env = loadServerEnv(
      {},
      {
        LOOMIC_AUTH_MODE: "local",
        LOOMIC_LOCAL_USER_EMAIL: "maker@local.test",
        LOOMIC_STORAGE_ROOT: "/tmp/zora-storage",
      },
    );

    expect(env.authMode).toBe("local");
    expect(env).not.toHaveProperty("localUserEmail");
    expect(env.localStorageRoot).toBe("/tmp/zora-storage");
  });

  it("ignores the retired generic OpenAI variables", () => {
    const env = loadServerEnv(
      {},
      {
        OPENAI_API_KEY: "legacy-key",
        OPENAI_API_BASE: "https://legacy.example/v1",
      },
    );

    expect(env.agentModel).toBe(DEFAULT_AGENT_MODEL);
    expect(env.providerConnections).toEqual([]);
    expect(env).not.toHaveProperty("openAIApiKey");
    expect(env).not.toHaveProperty("openAIApiBase");
  });

  it("chooses an enabled chat connection and ignores image-only credentials", () => {
    const env = loadServerEnv(
      {},
      {
        LOOMIC_PROVIDER_CHANGE2PRO_ENABLED: "true",
        LOOMIC_PROVIDER_CHANGE2PRO_BASE_URL: "https://api.change2pro.com",
        LOOMIC_PROVIDER_CHANGE2PRO_CHAT_GEMINI_API_KEY: "chat-key",
        LOOMIC_PROVIDER_CHANGE2PRO_CHAT_GEMINI_MODELS: "gemini-3.8-flash",
        LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_GEMINI_API_KEY: "image-key",
        LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_GEMINI_MODELS: "gemini-image-model",
      },
    );

    expect(env.agentModel).toBe("change2pro/gemini:gemini-3.8-flash");
  });

  it("does not register Gemini chat when its model list is empty", () => {
    const env = loadServerEnv(
      {},
      {
        LOOMIC_PROVIDER_CHANGE2PRO_ENABLED: "true",
        LOOMIC_PROVIDER_CHANGE2PRO_BASE_URL: "https://api.change2pro.com",
        LOOMIC_PROVIDER_CHANGE2PRO_CHAT_GEMINI_API_KEY: "chat-key",
        LOOMIC_PROVIDER_CHANGE2PRO_CHAT_GEMINI_MODELS: "",
        LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_GEMINI_API_KEY: "image-key",
        LOOMIC_PROVIDER_CHANGE2PRO_IMAGE_GEMINI_MODELS:
          "gemini-3-pro-image-preview",
      },
    );

    expect(env.providerConnections).toEqual([
      expect.objectContaining({
        connectionId: "image-gemini",
        capabilities: ["image"],
      }),
    ]);
    expect(
      env.providerConnections.map((connection) => connection.connectionId),
    ).not.toContain("chat-gemini");
  });

  it("does not register a connection when its API key is empty", () => {
    const env = loadServerEnv(
      {},
      {
        LOOMIC_PROVIDER_CHANGE2PRO_ENABLED: "true",
        LOOMIC_PROVIDER_CHANGE2PRO_BASE_URL: "https://api.change2pro.com",
        LOOMIC_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_MODELS: "gpt-6-sol",
      },
    );

    expect(env.providerConnections).toEqual([]);
  });

  it("ignores the retired Google media key", () => {
    const env = loadServerEnv({}, { GOOGLE_API_KEY: "google-key" });

    expect(env.agentModel).toBe(DEFAULT_AGENT_MODEL);
    expect(env).not.toHaveProperty("googleApiKey");
  });
});

it("loads queue slots and idle waits while accepting ignored legacy worker keys", () => {
  const env = loadServerEnv(
    {},
    {
      WORKER_CONCURRENCY: "1",
      WORKER_MAX_BATCH_SIZE: "1",
      WORKER_IMAGE_CONCURRENCY: "4",
      WORKER_VIDEO_CONCURRENCY: "2",
      WORKER_POLL_INTERVAL_MS: "750",
    },
  );
  expect(env).toMatchObject({
    workerImageConcurrency: 4,
    workerVideoConcurrency: 2,
    workerPollIntervalMs: 750,
  });
  expect(env).not.toHaveProperty("workerConcurrency");
  expect(env).not.toHaveProperty("workerMaxBatchSize");
  expect(
    loadServerEnv(
      {},
      { WORKER_IMAGE_CONCURRENCY: "-3", WORKER_POLL_INTERVAL_MS: "0" },
    ),
  ).not.toHaveProperty("workerImageConcurrency");
  expect(
    loadServerEnv({}, { WORKER_POLL_INTERVAL_MS: "0" }),
  ).not.toHaveProperty("workerPollIntervalMs");
});
