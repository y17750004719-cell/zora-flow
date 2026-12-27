import { filterProhibitedTools } from "@zora/shared";
import { describe, expect, it, vi } from "vitest";

import { readonlyToolsMiddleware } from "../../../../apps/server/src/agent/readonly-tools.js";
import { createMainAgentTools } from "../../../../apps/server/src/agent/tools/index.js";

it("keeps the main agent ask_user tool through filtering and middleware", async () => {
  const tools = createMainAgentTools({} as never, {
    createUserClient: vi.fn() as never,
    imageVision: { tools: [] } as never,
    providerConnections: [],
    pendingQuestions: {} as never,
  });
  const question = tools.find((tool) => tool.name === "ask_user");
  expect(question).toBeDefined();
  expect(filterProhibitedTools(tools)).toContain(question);
  const modelHandler = vi.fn().mockResolvedValue("allowed");
  await readonlyToolsMiddleware.wrapModelCall?.(
    { tools } as never,
    modelHandler,
  );
  expect(modelHandler.mock.calls[0]?.[0].tools).toContain(question);
  const request = {
    toolCall: { name: "ask_user", id: "question-1", args: {} },
  };
  const handler = vi.fn().mockResolvedValue("allowed");
  expect(
    await readonlyToolsMiddleware.wrapToolCall?.(request as never, handler),
  ).toBe("allowed");
  expect(handler).toHaveBeenCalledWith(request);
});

function createTools(providerConnections: unknown[]) {
  return createMainAgentTools({} as never, {
    createUserClient: vi.fn() as never,
    imageVision: { tools: [] } as never,
    providerConnections: providerConnections as never,
  }).map((tool) => tool.name);
}

const deepseekConnection = {
  providerId: "deepseek",
  connectionId: "deepseek-official",
  protocol: "responses",
  baseUrl: "https://api.deepseek.com",
  capabilities: ["chat"],
  models: ["deepseek-flash"],
  enabled: true,
  apiKey: "test-secret",
  webToolsEnabled: true,
};

describe("main agent DeepSeek web tool registration", () => {
  it("registers Search and Fetch only for an enabled official connection", () => {
    const tools = createTools([deepseekConnection]);

    expect(tools).toContain("web_search");
    expect(tools).toContain("web_fetch");
  });

  it("keeps web tools available when DeepSeek chat is disabled", () => {
    const tools = createTools([{ ...deepseekConnection, enabled: false }]);

    expect(tools).toContain("web_search");
    expect(tools).toContain("web_fetch");
  });

  it.each([
    { ...deepseekConnection, webToolsEnabled: false },
    { ...deepseekConnection, apiKey: undefined },
    { ...deepseekConnection, providerId: "change2pro" },
  ])(
    "does not register tools when the official connection is unavailable",
    (connection) => {
      const tools = createTools([connection]);

      expect(tools).not.toContain("web_search");
      expect(tools).not.toContain("web_fetch");
    },
  );
});

it("always provides link previews and only enables image search with an eligible connection", () => {
  const imageSearch = {
    ...deepseekConnection,
    protocol: "image-search",
    imageSearchConfig: {
      engine: "serper",
      priority: 100,
      safeSearch: "strict",
    },
  };
  expect(createTools([])).toContain("link_preview");
  expect(
    createTools([
      { ...imageSearch, enabled: false },
      { ...imageSearch, apiKey: " " },
    ]),
  ).not.toContain("image_search");
  expect(createTools([imageSearch, deepseekConnection])).toEqual(
    expect.arrayContaining([
      "link_preview",
      "image_search",
      "web_search",
      "web_fetch",
    ]),
  );
});

it("allows controlled bot tools and denies raw writes through both middleware gates", async () => {
  const names = [
    "remember_fact",
    "forget_fact",
    "read_memory_topic",
    "update_soul",
    "write_file",
    "edit_file",
    "execute",
    "bash",
    "shell",
  ];
  const tools = names.map((name) => ({ name }));
  let filtered: string[] = [];
  await readonlyToolsMiddleware.wrapModelCall?.(
    { tools } as never,
    async (request) => {
      filtered = request.tools.map((entry) => String(entry.name));
      return {} as never;
    },
  );
  expect(filtered).toEqual(names.slice(0, 4));
  for (const name of names) {
    let called = false;
    await readonlyToolsMiddleware.wrapToolCall?.(
      { toolCall: { name, id: "id", args: {} } } as never,
      async () => {
        called = true;
        return {} as never;
      },
    );
    expect(called).toBe(names.indexOf(name) < 4);
  }
});
