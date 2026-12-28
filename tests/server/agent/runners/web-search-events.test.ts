import { expect, it } from "vitest";
import {
  classifyAcpWebTool,
  extractAcpWebInput,
  extractBoundedWebResults,
  isCodexWebSearchUnsupportedError,
  normalizeCodexWebSearchItem,
  normalizeExternalBrandSource,
} from "../../../../apps/server/src/agent/runners/web-search-events.js";

const redact = (s: string) => s;
it("normalizes web actions, brands and bounded safe results", () => {
  expect(
    [
      "codex",
      "antigravity-acp",
      "claude-acp",
      "gemini",
      "opencode",
      "github-copilot-cli",
    ].map(normalizeExternalBrandSource),
  ).toEqual([
    "Codex",
    "Antigravity",
    "Claude",
    "Gemini",
    "OpenCode",
    "Copilot",
  ]);
  const result = normalizeCodexWebSearchItem(
    {
      query: "hello",
      action: { type: "openPage", url: "https://example.com/" },
      results: [
        { url: "javascript:bad", title: "bad" },
        { url: "https://user:pass@example.com", title: "bad" },
        { url: "https://example.com/a", title: "good" },
      ],
    },
    redact,
  );
  expect(result.input).toMatchObject({
    actionType: "open_page",
    query: "hello",
    domain: "example.com",
    source: "Codex",
  });
  expect(result.output.results).toHaveLength(1);
  expect(
    normalizeCodexWebSearchItem(
      {
        action: {
          type: "find_in_page",
          url: "https://example.com",
          pattern: "word",
        },
      },
      redact,
    ).input,
  ).toMatchObject({ actionType: "find_in_page", pattern: "word" });
  expect(
    extractAcpWebInput(
      { Query: "hello", Url: "file:///tmp/a", token: "secret" },
      "search",
      "claude-acp",
      redact,
    ),
  ).toEqual({ actionType: "search", source: "Claude", query: "hello" });
  expect(
    extractBoundedWebResults(
      Array.from({ length: 30 }, (_, i) => ({
        url: `https://example.com/${i}`,
      })),
      redact,
    ),
  ).toHaveLength(10);
  expect(classifyAcpWebTool("grep", "search")).toBeUndefined();
  expect(classifyAcpWebTool(undefined, "fetch")?.toolName).toBe("web_fetch");
});

it("distinguishes unsupported search from authorization and quota errors", () => {
  expect(
    isCodexWebSearchUnsupportedError({
      codexErrorInfo: "badRequest",
      message: "web_search not supported",
    }),
  ).toBe(true);
  expect(
    isCodexWebSearchUnsupportedError({
      codexErrorInfo: "unauthorized",
      message: "web_search not supported",
    }),
  ).toBe(false);
  expect(
    isCodexWebSearchUnsupportedError({
      codexErrorInfo: "rateLimitExceeded",
      message: "web_search not supported",
    }),
  ).toBe(false);
});
