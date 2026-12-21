import { describe, expect, it, vi } from "vitest";

import { createMainAgentTools } from "../../../../apps/server/src/agent/tools/index.js";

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
