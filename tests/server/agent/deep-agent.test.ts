import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { ChatOpenAICompletions, ChatOpenAIResponses } from "@langchain/openai";
import type { ThinkingEffort } from "@zora/shared";
import { createSubAgentMiddleware } from "deepagents";
import { createAgent } from "langchain";
import { describe, expect, it, vi } from "vitest";

import { createContextMiddleware } from "../../../apps/server/src/agent/compaction.js";
import {
  createDefaultModelSpecifier,
  createLoomicDeepAgent,
  createStreamingChatModel,
} from "../../../apps/server/src/agent/deep-agent.js";
import { createImageHarness } from "../../../apps/server/src/agent/image-harness.js";
import type {
  ProviderConnection,
  ServerEnv,
} from "../../../apps/server/src/config/env.js";

vi.mock("langchain", { spy: true });
vi.mock("deepagents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("deepagents")>();
  return {
    ...actual,
    createSubAgentMiddleware: vi.fn(actual.createSubAgentMiddleware),
  };
});
vi.mock("../../../apps/server/src/agent/compaction.js", { spy: true });
vi.mock("../../../apps/server/src/agent/image-harness.js", { spy: true });

function deepSeekConnection(
  apiKey?: string,
  protocol: ProviderConnection["protocol"] = "responses",
): ProviderConnection {
  return {
    providerId: "deepseek",
    connectionId: "deepseek-official",
    protocol,
    ...(apiKey ? { apiKey } : {}),
    baseUrl: "https://api.deepseek.com",
    capabilities: ["chat"],
    models: ["deepseek-flash"],
    enabled: true,
  };
}

function testEnv(providerConnections: ProviderConnection[]): ServerEnv {
  return {
    dataRoot: "/tmp/zora-test",
    authMode: "local",
    agentBackendMode: "state",
    agentModel: "deepseek/deepseek-official:deepseek-flash",
    providerConnections,
    localStorageRoot: "/tmp/zora-test/storage",
    port: 3001,
    version: "test",
    webOrigin: "http://localhost:3000",
  };
}

const efforts: readonly ThinkingEffort[] = [
  "default",
  "off",
  "on",
  "low",
  "medium",
  "high",
  "xhigh",
];

function relay(
  protocol: ProviderConnection["protocol"],
  model: string,
  overrides: Partial<ProviderConnection> = {},
): ProviderConnection {
  return {
    providerId: "relay",
    connectionId: "chat",
    protocol,
    models: [model],
    enabled: true,
    apiKey: "test-key",
    capabilities: ["chat"],
    baseUrl: "https://relay.test",
    ...overrides,
  };
}

function connectedModel(
  connection: ProviderConnection,
  thinkingEffort: ThinkingEffort,
) {
  const spec = `${connection.providerId}/${connection.connectionId}:${connection.models[0]}`;
  return createStreamingChatModel(spec, testEnv([connection]), {
    thinkingEffort,
  });
}

describe("thinking parameters in real SDK models", () => {
  it.each(["ultra", "persistent"])(
    "uses native defaults for unsupported %s",
    (effort) => {
      const openai = relay("responses", "gpt-5.4");
      const gemini = relay("gemini", "gemini-2.5-flash");
      const deepseek = deepSeekConnection("key", "chat-completions");
      expect(
        (
          connectedModel(openai, effort) as ChatOpenAIResponses
        ).invocationParams({}).reasoning,
      ).toEqual(
        (
          connectedModel(openai, "default") as ChatOpenAIResponses
        ).invocationParams({}).reasoning,
      );
      expect(
        (connectedModel(gemini, effort) as ChatGoogleGenerativeAI)
          .thinkingConfig,
      ).toEqual(
        (connectedModel(gemini, "default") as ChatGoogleGenerativeAI)
          .thinkingConfig,
      );
      expect(
        (
          connectedModel(deepseek, effort) as ChatOpenAICompletions
        ).invocationParams({}),
      ).toEqual(
        (
          connectedModel(deepseek, "default") as ChatOpenAICompletions
        ).invocationParams({}),
      );
    },
  );

  it.each([
    relay("responses", "gpt-5.2"),
    relay("responses", "openai/gpt-5.2"),
    relay("responses", "gpt-6.2-sol", { providerId: "change2pro" }),
    relay("responses", "gpt-6.1-sol", { providerId: "change2pro" }),
    deepSeekConnection("key"),
    { ...deepSeekConnection("key"), models: ["deepseek-v4-pro"] },
  ])(
    "maps Responses efforts for $providerId/$connectionId $models",
    (connection) => {
      const expected = [
        undefined,
        { effort: "none" },
        undefined,
        { effort: "low", summary: "auto" },
        { effort: "medium", summary: "auto" },
        { effort: "high", summary: "auto" },
        { effort: "xhigh", summary: "auto" },
      ];
      for (const [index, effort] of efforts.entries()) {
        const model = connectedModel(connection, effort) as ChatOpenAIResponses;
        expect(model).toBeInstanceOf(ChatOpenAIResponses);
        expect(model.invocationParams({}).reasoning, effort).toEqual(
          expected[index],
        );
      }
    },
  );

  it.each([
    [
      "gpt-5.2",
      [undefined, "none", undefined, "low", "medium", "high", "xhigh"],
    ],
    [
      "gpt-6.1-sol",
      [undefined, "none", undefined, "low", "medium", "high", "xhigh"],
    ],
    [
      "openai/o3",
      [undefined, undefined, undefined, "low", "medium", "high", undefined],
    ],
    ["gpt-4o", []],
    ["gpt-5.2-chat-latest", []],
    ["o1-preview", []],
  ] as const)("maps Chat Completions efforts for %s", (name, expected) => {
    const connection = relay("chat-completions", name);
    for (const [index, effort] of efforts.entries()) {
      const model = connectedModel(connection, effort) as ChatOpenAICompletions;
      expect(model).toBeInstanceOf(ChatOpenAICompletions);
      expect(model.invocationParams({}).reasoning_effort, effort).toBe(
        expected[index],
      );
    }
  });

  it("routes DeepSeek Chat Completions and ZHENZHEN through their adapters", () => {
    const name = "deepseek/deepseek-v4.1-flash";
    const zhenzhen = relay("chat-completions", name, {
      providerId: "ZHENZHEN",
      connectionId: "z-chat",
      baseUrl: "https://api.seedance.nz/v1",
    });
    for (const effort of efforts) {
      const completions = connectedModel(
        deepSeekConnection("key", "chat-completions"),
        effort,
      ) as ChatOpenAICompletions;
      const addon = connectedModel(zhenzhen, effort) as ChatOpenAICompletions;
      const level =
        effort === "default" || effort === "on" || effort === "off"
          ? undefined
          : effort;
      const thinking =
        effort === "off"
          ? { type: "disabled" }
          : level
            ? { type: "enabled" }
            : undefined;
      for (const params of [
        completions.invocationParams({}),
        addon.invocationParams({}),
      ]) {
        expect(Reflect.get(params, "thinking"), effort).toEqual(thinking);
      }
      expect(completions.invocationParams({}).reasoning_effort, effort).toBe(
        level,
      );
      expect(addon.invocationParams({}).reasoning_effort, effort).toBe(
        effort === "off" ? "none" : level,
      );
    }
  });

  it("keeps the configured DeepSeek toggle behavior", () => {
    const connection = {
      ...deepSeekConnection("key", "chat-completions"),
      modelRules: { "deepseek-flash": { thinkingMode: "toggle" } },
    } as const satisfies ProviderConnection;
    for (const effort of ["on", "xhigh"] as const) {
      const model = connectedModel(connection, effort) as ChatOpenAICompletions;
      const params = model.invocationParams({});
      expect(Reflect.get(params, "thinking"), effort).toEqual(
        effort === "on" ? { type: "enabled" } : undefined,
      );
      expect(params.reasoning_effort).toBeUndefined();
    }
  });

  it.each([
    ["gemini-2.5-flash", [-1, 0, -1, 1024, 8192, 24576, -1], []],
    [
      "gemini-3-flash-preview",
      [],
      [undefined, "MINIMAL", undefined, "LOW", "MEDIUM", "HIGH"],
    ],
    [
      "gemini-3-pro-preview",
      [],
      [undefined, undefined, undefined, "LOW", undefined, "HIGH"],
    ],
    ["gemini-2.0-flash", [], []],
  ] as const)("maps Gemini relay efforts for %s", (name, budgets, levels) => {
    for (const [index, thinkingEffort] of efforts.entries()) {
      const budget = budgets[index];
      const level = levels[index];
      const relayModel = connectedModel(
        relay("gemini", name),
        thinkingEffort,
      ) as ChatGoogleGenerativeAI;
      expect(relayModel).toBeInstanceOf(ChatGoogleGenerativeAI);
      expect(relayModel.invocationParams({})).toEqual({});
      expect(relayModel.thinkingConfig?.thinkingBudget, thinkingEffort).toBe(
        budget,
      );
      expect(relayModel.thinkingConfig?.thinkingLevel, thinkingEffort).toBe(
        level,
      );
      if (budget !== undefined && budget > 0) {
        expect(relayModel.maxOutputTokens).toBe(8192 + budget);
      }
    }
  });

  it.each([
    [12_000, 3808],
    [8192, 128],
    [128, -1],
  ] as const)(
    "clamps relay thinking within a configured %s-token output cap",
    (maxOutputTokens, thinkingBudget) => {
      const connection = relay("gemini", "alias", {
        modelRules: { alias: { baseModel: "gemini-2.5-pro" } },
        modelContexts: { alias: { maxOutputTokens } },
      });
      const model = connectedModel(
        connection,
        "high",
      ) as ChatGoogleGenerativeAI;
      expect(model.maxOutputTokens).toBe(maxOutputTokens);
      expect(model.thinkingConfig?.thinkingBudget).toBe(thinkingBudget);
      expect(maxOutputTokens).toBeGreaterThan(thinkingBudget);
    },
  );

  it("applies a Gemini relay rule declaring levels without a base model", () => {
    const connection = relay("gemini", "alias", {
      modelRules: { alias: { thinkingEfforts: ["low", "high"] } },
    });
    const high = connectedModel(connection, "high") as ChatGoogleGenerativeAI;
    const invalid = connectedModel(
      connection,
      "medium",
    ) as ChatGoogleGenerativeAI;
    expect(high.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingLevel: "HIGH",
    });
    expect(invalid.thinkingConfig).toEqual({ includeThoughts: true });
  });

  it.each([
    ["medium", 8192],
    ["high", 24576],
  ] as const)(
    "preserves the answer budget in the Gemini %s request body",
    async (thinkingEffort, thinkingBudget) => {
      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(
          async () =>
            new Response(
              `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }] })}\n\n`,
              { headers: { "content-type": "text/event-stream" } },
            ),
        );
      try {
        const name = "gemini-2.5-flash";
        const custom = connectedModel(relay("gemini", name), thinkingEffort);
        await custom.invoke("test");
        expect(fetchMock).toHaveBeenCalledOnce();
        for (const [url, request] of fetchMock.mock.calls) {
          expect(String(url)).toMatch(/streamGenerateContent/);
          expect(JSON.parse(String(request?.body))).toMatchObject({
            generationConfig: {
              maxOutputTokens: 8192 + thinkingBudget,
              thinkingConfig: { includeThoughts: true, thinkingBudget },
            },
          });
        }
      } finally {
        fetchMock.mockRestore();
      }
    },
  );

  it.each([
    ["/v1", ""],
    ["/v1beta", ""],
    ["/proxy/v1", "/proxy"],
  ])(
    "normalizes the real Gemini chat request base %s",
    async (suffix, prefix) => {
      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(
          async () =>
            new Response(
              `data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }] })}\n\n`,
              { headers: { "content-type": "text/event-stream" } },
            ),
        );
      try {
        const custom = connectedModel(
          relay("gemini", "gemini-2.5-flash", {
            baseUrl: `https://relay.test${suffix}`,
          }),
          "medium",
        );
        await custom.invoke("fixture");
        expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
          `https://relay.test${prefix}/v1beta/models/`,
        );
      } finally {
        fetchMock.mockRestore();
      }
    },
  );

  it("isolates the main Agent's xhigh effort from the critic, summary and delegated agents", () => {
    const model = "relay/chat:gpt-6.2-sol";
    const agent = createLoomicDeepAgent({
      env: testEnv([relay("responses", "gpt-6.2-sol")]),
      model,
      canvasId: "test-canvas",
      thinkingEffort: "xhigh",
    });
    try {
      const main = vi.mocked(createAgent).mock.lastCall?.[0]
        .model as ChatOpenAIResponses;
      const critic = vi.mocked(createImageHarness).mock.lastCall?.[0]
        .model as ChatOpenAIResponses;
      const summary = vi.mocked(createContextMiddleware).mock.lastCall?.[0]
        .model as ChatOpenAIResponses;
      const subagents = vi.mocked(createSubAgentMiddleware).mock.lastCall?.[0];
      expect(main.invocationParams({}).reasoning).toEqual({
        effort: "xhigh",
        summary: "auto",
      });
      expect(critic.invocationParams({}).reasoning).toBeUndefined();
      expect(critic.caller).toHaveProperty("maxRetries", 0);
      expect(summary.invocationParams({}).reasoning).toBeUndefined();
      expect(subagents?.defaultModel).toBe(summary);
      expect(subagents?.subagents).toHaveLength(2);
      for (const subagent of subagents?.subagents ?? []) {
        expect(subagent).not.toHaveProperty("model");
        expect(subagent).not.toHaveProperty("thinkingEffort");
      }
    } finally {
      agent.dispose?.();
    }
  });
});

it("lists workspace skills after the main media execution guidance", () => {
  const agent = createLoomicDeepAgent({
    env: testEnv([deepSeekConnection("test-key")]),
    canvasId: "test-canvas",
    workspaceSkills: [
      {
        name: "image-prompt",
        description: "Build an image prompt.",
        path: "/workspace/skills/image-prompt/SKILL.md",
        content: "Build an image prompt.",
        files: [],
      },
    ],
  });
  try {
    const prompt = vi.mocked(createAgent).mock.lastCall?.[0].systemPrompt;
    expect(typeof prompt).toBe("string");
    const [instructions, skills] = String(prompt).split("## 当前工作区技能\n");
    expect(instructions).toContain(
      "把技能产出的最终提示词直接传给对应生成工具",
    );
    expect(skills).toContain("**image-prompt**");
    expect(skills).toContain("/workspace/skills/image-prompt/SKILL.md");
  } finally {
    agent.dispose?.();
  }
});

it("omits the Skills section when the workspace provides no skills", () => {
  const agent = createLoomicDeepAgent({
    env: testEnv([deepSeekConnection("test-key")]),
    canvasId: "test-canvas",
    workspaceSkills: [],
  });
  try {
    const prompt = vi.mocked(createAgent).mock.lastCall?.[0].systemPrompt;
    expect(typeof prompt).toBe("string");
    expect(prompt).not.toContain("## 当前工作区技能");
  } finally {
    agent.dispose?.();
  }
});

it("requires the exact route for a system-assigned connection ID", () => {
  const connection: ProviderConnection = {
    providerId: "change2pro",
    connectionId: "conn-00000000-0000-4000-8000-000000000000",
    protocol: "responses",
    apiKey: "test-key",
    baseUrl: "https://relay.test",
    capabilities: ["chat"],
    models: ["gpt-6.1-sol"],
    enabled: true,
  };
  const env = testEnv([connection]);
  expect(
    createStreamingChatModel(
      `change2pro/${connection.connectionId}:gpt-6.1-sol`,
      env,
    ),
  ).toBeInstanceOf(ChatOpenAIResponses);
  expect(
    createDefaultModelSpecifier({ ...env, agentModel: "gpt-6.1-sol" }),
  ).toBe(`change2pro/${connection.connectionId}:gpt-6.1-sol`);
  expect(createStreamingChatModel("gpt-6.1-sol", env)).toBeInstanceOf(
    ChatOpenAIResponses,
  );
  const other = { ...connection, providerId: "backup" };
  const ambiguous = testEnv([connection, other]);
  expect(() => createStreamingChatModel("gpt-6.1-sol", ambiguous)).toThrow(
    "Ambiguous chat model",
  );
  expect(() => createStreamingChatModel("unlisted-model", env)).toThrow(
    "No configured chat connection",
  );
  expect(
    createStreamingChatModel(
      `backup/${other.connectionId}:gpt-6.1-sol`,
      ambiguous,
    ),
  ).toBeInstanceOf(ChatOpenAIResponses);
  for (const route of ["responses", "chat-responses"]) {
    expect(() =>
      createStreamingChatModel(`change2pro/${route}:gpt-6.1-sol`, env),
    ).toThrow();
  }
});

describe("DeepSeek Agent routing", () => {
  it.each([
    ["gemini-2.0-flash", undefined],
    ["gemini-2.5-flash", { includeThoughts: true, thinkingBudget: -1 }],
    ["gemini-3.1-pro-preview", { includeThoughts: true }],
  ] as const)("uses the Gemini thinking contract for %s", (name, expected) => {
    const connection: ProviderConnection = {
      providerId: "relay",
      connectionId: "chat",
      protocol: "gemini",
      apiKey: "key",
      baseUrl: "https://relay.test",
      capabilities: ["chat"],
      models: [name],
      enabled: true,
    };
    const model = createStreamingChatModel(
      `relay/chat:${name}`,
      testEnv([connection]),
    );
    expect(model).toBeInstanceOf(ChatGoogleGenerativeAI);
    expect((model as ChatGoogleGenerativeAI).thinkingConfig).toEqual(expected);
  });
  it("resolves a chat alias with explicit category and thinking overrides", () => {
    const connection: ProviderConnection = {
      providerId: "relay",
      connectionId: "chat",
      protocol: "gemini",
      apiKey: "key",
      baseUrl: "https://relay.test",
      capabilities: ["chat"],
      models: ["image-named-chat"],
      enabled: true,
      modelRules: {
        "image-named-chat": {
          category: "chat",
          baseModel: "gemini-2.5-flash",
          supportsThinking: false,
        },
      },
    };
    const model = createStreamingChatModel(
      "relay/chat:image-named-chat",
      testEnv([connection]),
      { thinkingEffort: "high" },
    ) as ChatGoogleGenerativeAI;
    expect(model.model).toBe("image-named-chat");
    expect(model.thinkingConfig).toBeUndefined();
  });
  it("keeps ZHENZHEN-hosted DeepSeek models on the ZHENZHEN Chat Completions route", () => {
    const model = createStreamingChatModel(
      "ZHENZHEN/z-chat:deepseek/deepseek-v4.1-flash",
      testEnv([
        {
          providerId: "ZHENZHEN",
          connectionId: "z-chat",
          protocol: "chat-completions",
          apiKey: "z-key",
          baseUrl: "https://api.seedance.nz/v1",
          capabilities: ["chat"],
          models: ["deepseek/deepseek-v4.1-flash"],
          enabled: true,
        },
      ]),
    );
    expect(model).toBeInstanceOf(ChatOpenAICompletions);
    expect((model as ChatOpenAICompletions).model).toBe(
      "deepseek/deepseek-v4.1-flash",
    );
    expect((model as ChatOpenAICompletions).clientConfig.baseURL).toBe(
      "https://api.seedance.nz/v1",
    );
  });
  it("uses Responses by default for the canonical official connection", () => {
    const model = createStreamingChatModel(
      "deepseek/deepseek-official:deepseek-flash",
      testEnv([deepSeekConnection("test-key")]),
    );

    expect(model).toBeInstanceOf(ChatOpenAIResponses);
  });

  it("routes the official connection through Chat Completions when selected", () => {
    const model = createStreamingChatModel(
      "deepseek/deepseek-official:deepseek-flash",
      testEnv([deepSeekConnection("test-key", "chat-completions")]),
    );

    expect(model).toBeInstanceOf(ChatOpenAICompletions);
  });

  it("requires a key for an enabled official route", () => {
    expect(() =>
      createStreamingChatModel(
        "deepseek/deepseek-official:deepseek-flash",
        testEnv([deepSeekConnection()]),
      ),
    ).toThrow("DeepSeek official API key is not configured.");
  });
});

it("exposes ask_user only to the main agent", async () => {
  const { PendingQuestionRegistry } = await import(
    "../../../apps/server/src/agent/pending-question-registry.js"
  );
  const pendingQuestions = new PendingQuestionRegistry();
  const agent = createLoomicDeepAgent({
    env: testEnv([deepSeekConnection("test-key")]),
    canvasId: "canvas",
    pendingQuestions,
  });
  try {
    const main = vi.mocked(createAgent).mock.lastCall?.[0];
    const subagents = vi.mocked(createSubAgentMiddleware).mock.lastCall?.[0];
    expect(
      main?.tools?.map((tool) =>
        typeof tool === "object" && "name" in tool ? tool.name : undefined,
      ),
    ).toContain("ask_user");
    expect(subagents?.defaultTools?.map((tool) => tool.name)).not.toContain(
      "ask_user",
    );
    for (const subagent of subagents?.subagents ?? [])
      if ("tools" in subagent)
        expect(
          subagent.tools?.map((tool) =>
            typeof tool === "object" && "name" in tool ? tool.name : undefined,
          ),
        ).not.toContain("ask_user");
  } finally {
    agent.dispose?.();
    pendingQuestions.dispose();
  }
});

it("limits bot tools to the main agent and injects its context", async () => {
  const { BotStorageService } = await import(
    "../../../apps/server/src/features/bot/bot-storage-service.js"
  );
  const agent = createLoomicDeepAgent({
    env: testEnv([deepSeekConnection("test-key")]),
    canvasId: "canvas",
    botService: new BotStorageService("/tmp/zora-unused-bot-test"),
    botContextBlock: "<zora_bot_context>fresh memory</zora_bot_context>",
  });
  try {
    const main = vi.mocked(createAgent).mock.lastCall?.[0];
    const subagents = vi.mocked(createSubAgentMiddleware).mock.lastCall?.[0];
    const mainNames =
      main?.tools?.map((tool) =>
        typeof tool === "object" && "name" in tool ? tool.name : undefined,
      ) ?? [];
    for (const name of [
      "remember_fact",
      "forget_fact",
      "read_memory_topic",
      "update_soul",
    ]) {
      expect(mainNames).toContain(name);
      expect(subagents?.defaultTools?.map((tool) => tool.name)).not.toContain(
        name,
      );
      for (const subagent of subagents?.subagents ?? [])
        if ("tools" in subagent)
          expect(
            subagent.tools?.map((tool) =>
              typeof tool === "object" && "name" in tool
                ? tool.name
                : undefined,
            ),
          ).not.toContain(name);
    }
    expect(main?.systemPrompt).toContain("fresh memory");
  } finally {
    agent.dispose?.();
  }
});
