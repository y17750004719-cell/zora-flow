import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import {
  type ProviderCapability,
  loadServerEnv,
} from "../../../apps/server/src/config/env.js";
import { registerAllProviders } from "../../../apps/server/src/generation/providers/register-all.js";
import { clearProviders } from "../../../apps/server/src/generation/providers/registry.js";
import { registerImageModelRoutes } from "../../../apps/server/src/http/image-models.js";
import { registerModelRoutes } from "../../../apps/server/src/http/models.js";
import { registerVideoModelRoutes } from "../../../apps/server/src/http/video-models.js";

async function getModels(source: NodeJS.ProcessEnv) {
  const app = Fastify();
  await registerModelRoutes(app, loadServerEnv({}, source));
  try {
    const response = await app.inject({ method: "GET", url: "/api/models" });
    return response.json<{ models: Array<Record<string, unknown>> }>().models;
  } finally {
    await app.close();
  }
}

async function getCatalog(env: ReturnType<typeof loadServerEnv>) {
  const app = Fastify();
  await registerModelRoutes(app, env);
  try {
    const response = await app.inject({ method: "GET", url: "/api/models" });
    return {
      statusCode: response.statusCode,
      body: response.json() as {
        models: Array<
          Pick<import("@zora/shared").ModelInfo, "id" | "thinking">
        >;
        defaultModel?: string;
      },
    };
  } finally {
    await app.close();
  }
}

describe("GET /api/models", () => {
  afterEach(clearProviders);

  it("returns thinking capabilities for native models and configured aliases", async () => {
    const { body, statusCode } = await getCatalog(
      loadServerEnv(
        {
          providerConnections: [
            {
              providerId: "relay",
              connectionId: "responses",
              protocol: "responses",
              baseUrl: "https://relay.example/v1",
              apiKey: "test-key",
              enabled: true,
              capabilities: ["chat"],
              models: [
                "openai/gpt-5.2",
                "gpt-5.2-chat-latest",
                "gpt-6.2-sol",
                "alias",
              ],
              modelRules: {
                alias: { baseModel: "openai/o3", supportsThinking: false },
              },
            },
            {
              providerId: "deepseek",
              connectionId: "deepseek-official",
              protocol: "responses",
              baseUrl: "https://api.deepseek.com",
              apiKey: "test-key",
              enabled: true,
              capabilities: ["chat"],
              models: ["deepseek-flash"],
            },
          ],
        },
        {},
      ),
    );
    expect(statusCode).toBe(200);
    const capability = (id: string) =>
      body.models.find((model) => model.id === id)?.thinking;
    expect(capability("deepseek/deepseek-official:deepseek-flash")).toEqual({
      supported: true,
      mode: "levels",
      efforts: ["default", "off", "low", "medium", "high", "xhigh"],
      defaultEffort: "default",
    });
    for (const model of ["openai/gpt-5.2", "gpt-6.2-sol"]) {
      expect(capability(`relay/responses:${model}`)?.efforts).toEqual([
        "default",
        "off",
        "low",
        "medium",
        "high",
        "xhigh",
      ]);
    }
    for (const model of ["gpt-5.2-chat-latest", "alias"]) {
      expect(capability(`relay/responses:${model}`)).toEqual({
        supported: false,
        mode: "none",
        efforts: [],
        defaultEffort: "default",
      });
    }
  });

  it("exposes standard image formats separately from 2.6-only options", async () => {
    registerAllProviders(
      loadServerEnv(
        {
          providerConnections: [
            {
              providerId: "relay",
              connectionId: "images",
              protocol: "openai-image",
              baseUrl: "https://relay.example/v1",
              apiKey: "test-key",
              enabled: true,
              capabilities: ["image"],
              models: ["gpt-image-1.5", "gpt-image-2.6-flare"],
            },
          ],
        },
        {},
      ),
    );
    const app = Fastify();
    await registerImageModelRoutes(app);
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/image-models",
      });
      expect(response.statusCode).toBe(200);
      const [older, flare] = response.json().models;
      expect(older).toMatchObject({
        id: "relay/images:gpt-image-1.5",
        imageCapabilities: { outputFormats: ["png", "jpg", "webp"] },
      });
      expect(older.imageCapabilities.gif).toBeUndefined();
      expect(older).toHaveProperty("protocol", "openai-image");
      expect(flare).toMatchObject({
        imageCapabilities: {
          outputFormats: expect.arrayContaining(["gif"]),
          gif: expect.any(Object),
        },
        protocol: "openai-image",
      });
    } finally {
      await app.close();
    }
  });

  it.each(
    [["chat"], ["image"], ["chat", "image", "video"]].map((capabilities) => ({
      capabilities: capabilities as ProviderCapability[],
    })),
  )(
    "categorizes mixed OpenAI models independently of API capabilities $capabilities",
    async ({ capabilities }) => {
      const env = loadServerEnv(
        {
          providerConnections: [
            {
              providerId: "openai",
              connectionId: "openai-all",
              protocol: "responses",
              baseUrl: "https://api.openai.example/v1",
              apiKey: "test-key",
              capabilities,
              models: ["dall-e-3", "gpt-4", "sora-2", "gpt-4", "dall-e-3"],
              enabled: true,
            },
          ],
        },
        {},
      );
      registerAllProviders(env);
      const app = Fastify();
      await registerModelRoutes(app, env);
      await registerImageModelRoutes(app);
      await registerVideoModelRoutes(app);
      try {
        const chat = (
          await app.inject({ method: "GET", url: "/api/models" })
        ).json().models;
        const image = (
          await app.inject({ method: "GET", url: "/api/image-models" })
        ).json().models;
        const video = (
          await app.inject({ method: "GET", url: "/api/video-models" })
        ).json().models;
        expect(chat.map((model: { id: string }) => model.id)).toEqual([
          "openai/openai-all:gpt-4",
        ]);
        expect(image.map((model: { id: string }) => model.id)).toEqual([
          "openai/openai-all:dall-e-3",
        ]);
        expect(video).toEqual([]);
        expect(JSON.stringify({ chat, image })).not.toContain("test-key");
      } finally {
        await app.close();
      }
    },
  );

  it("does not expose legacy OpenAI models from the retired variables", async () => {
    const models = await getModels({
      OPENAI_API_KEY: "legacy-key",
      OPENAI_API_BASE: "https://legacy.example/v1",
    });

    expect(models).toEqual([]);
  });

  it("exposes configured chat models without returning credentials", async () => {
    const models = await getModels({
      GOOGLE_API_KEY: "google-key",
      LOOMIC_PROVIDER_CHANGE2PRO_ENABLED: "true",
      LOOMIC_PROVIDER_CHANGE2PRO_BASE_URL: "https://api.change2pro.com",
      LOOMIC_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_API_KEY: "responses-key",
      LOOMIC_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_MODELS: "gpt-6-astra",
    });

    expect(models.map((model) => model.id)).not.toContain(
      "google:gemini-2.5-flash",
    );
    expect(models.map((model) => model.id)).toContain(
      "change2pro/responses:gpt-6-astra",
    );
    expect(JSON.stringify(models)).not.toContain("responses-key");
  });

  it("normalizes a historical chat route alias in the default model", async () => {
    const env = loadServerEnv(
      {
        agentModel: "relay/chat-responses:gpt-4.1",
        providerConnections: [
          {
            providerId: "relay",
            connectionId: "chat-responses",
            protocol: "responses",
            baseUrl: "https://relay.example/v1",
            apiKey: "fixture-key",
            capabilities: ["chat"],
            models: ["gpt-4.1"],
            enabled: true,
          },
        ],
      },
      {},
    );
    registerAllProviders(env);
    const catalog = await getCatalog(env);
    expect(catalog.body.defaultModel).toBe("relay/responses:gpt-4.1");
  });

  it("returns the real available default route and keeps the catalog available when Auto is ambiguous", async () => {
    const connection = (connectionId: string) => ({
      providerId: "Relay",
      connectionId,
      protocol: "responses",
      baseUrl: "https://example.test/v1",
      apiKey: "fixture",
      enabled: true,
      capabilities: ["chat"] as ProviderCapability[],
      models: ["gpt-6-sol"],
    });
    const env = loadServerEnv(
      {
        agentModel: "gpt-6-sol",
        providerConnections: [connection("first"), connection("second")],
      },
      {},
    );
    const ambiguous = await getCatalog(env);
    expect(ambiguous.statusCode).toBe(200);
    expect(ambiguous.body.models.map(({ id }) => id)).toEqual([
      "Relay/first:gpt-6-sol",
      "Relay/second:gpt-6-sol",
    ]);
    expect(ambiguous.body).not.toHaveProperty("defaultModel");

    const explicit = await getCatalog({
      ...env,
      agentModel: "Relay/second:gpt-6-sol",
    });
    expect(explicit.body.defaultModel).toBe("Relay/second:gpt-6-sol");
  });

  it("uses the authenticated workspace default for an explicit uppercase UUID route", async () => {
    const env = loadServerEnv(
      {
        agentModel: "relay/chat:gpt-6-sol",
        providerConnections: [
          {
            providerId: "Relay",
            connectionId: "8d5b9e24-3e4e-4c50-b6a3-9c0ea982b8bf",
            protocol: "responses",
            baseUrl: "https://example.test/v1",
            apiKey: "fixture",
            enabled: true,
            capabilities: ["chat"],
            models: ["gpt-6-sol"],
          },
        ],
      },
      {},
    );
    const app = Fastify();
    await registerModelRoutes(app, env, {
      auth: {
        authenticate: async () => ({
          id: "user",
          email: "u",
          accessToken: "fixture",
          userMetadata: {},
        }),
      },
      viewerService: {
        ensureViewer: async () => ({ workspace: { id: "workspace" } }),
      } as never,
      settingsService: {
        getWorkspaceSettings: async () => ({
          defaultModel: "Relay/8d5b9e24-3e4e-4c50-b6a3-9c0ea982b8bf:gpt-6-sol",
        }),
      } as never,
    });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/models",
        headers: { authorization: "Bearer fixture" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().defaultModel).toBe(
        "Relay/8d5b9e24-3e4e-4c50-b6a3-9c0ea982b8bf:gpt-6-sol",
      );
    } finally {
      await app.close();
    }
  });
});

it("excludes image-search connections from the model catalog", async () => {
  const catalog = await getCatalog(
    loadServerEnv(
      {
        providerConnections: [
          {
            providerId: "pictures",
            connectionId: "search",
            protocol: "image-search",
            baseUrl: "https://provider.test",
            apiKey: "test-key",
            enabled: true,
            capabilities: ["search", "chat"],
            models: ["gpt-4o"],
          },
        ],
      },
      {},
    ),
  );
  expect(catalog.statusCode).toBe(200);
  expect(catalog.body.models.some(({ id }) => id.startsWith("pictures/"))).toBe(
    false,
  );
});
