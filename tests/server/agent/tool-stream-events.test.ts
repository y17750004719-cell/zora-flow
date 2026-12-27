import { expect, it } from "vitest";
import { adaptDeepAgentStream } from "../../../apps/server/src/agent/stream-adapter.js";
import {
  formatToolCompletedEvent,
  formatToolStartedEvent,
} from "../../../apps/server/src/agent/tool-stream-events.js";

it("shares media and visual event formatting with the built-in stream", async () => {
  const now = () => "2026-12-22T00:00:00.000Z";
  for (const toolName of ["generate_image", "image_search"]) {
    const key = {
      runId: "run",
      toolCallId: "tool",
      toolName,
      timestamp: now(),
    };
    const input = {
      prompt: "Poster sk-abc123secret",
      pluginOptions: { secret: "hidden" },
    };
    const output =
      toolName === "generate_image"
        ? { jobId: "job", jobPending: true, summary: "Working" }
        : { images: [{ proxyToken: "visible" }] };
    const stream = adaptDeepAgentStream({
      runId: key.runId,
      sessionId: "session",
      conversationId: "conversation",
      now,
      stream: (async function* () {
        yield {
          event: "on_tool_start",
          name: toolName,
          run_id: key.toolCallId,
          data: { input },
        };
        yield {
          event: "on_tool_end",
          name: toolName,
          run_id: key.toolCallId,
          data: { output },
        };
      })(),
    });
    const events = [];
    for await (const event of stream)
      if (event.type.startsWith("tool.")) events.push(event);
    expect(events).toEqual([
      formatToolStartedEvent(key, input),
      formatToolCompletedEvent(key, output),
    ]);
  }
  const visual = (text: string) =>
    formatToolCompletedEvent(
      {
        runId: "run",
        toolCallId: "tool",
        toolName: "image_search",
        timestamp: now(),
      },
      { text },
    );
  expect(visual("图".repeat(16000)).output).toBeDefined();
  expect(visual("图".repeat(17000)).output).toBeUndefined();
});

it("retains bounded multi-question answers larger than the generic tool output limit", () => {
  const answers = Array.from({ length: 6 }, (_, i) => ({
    questionId: String(i),
    selectedLabels: [],
    otherText: "答".repeat(2000),
  }));
  const output = { status: "answered", answers };
  const event = formatToolCompletedEvent(
    {
      runId: "run",
      toolCallId: "tool",
      toolName: "ask_user",
      timestamp: "2026-12-22T00:00:00.000Z",
    },
    output,
  );
  expect(event.output).toEqual(output);
});

it("preserves structured large web results", () => {
  const base = {
    runId: "run",
    toolCallId: "tool",
    timestamp: "2026-12-22T00:00:00.000Z",
  };
  const fetch = formatToolCompletedEvent(
    { ...base, toolName: "web_fetch" },
    {
      title: "Page",
      url: "https://example.com",
      content: "a".repeat(70000),
      content_length: 70000,
    },
  );
  expect(fetch.output).toMatchObject({
    title: "Page",
    url: "https://example.com",
    content_length: 70000,
    truncated: true,
  });
  const search = formatToolCompletedEvent(
    { ...base, toolName: "web_search" },
    {
      result_count: 1,
      results: [
        {
          title: "Result",
          url: "https://example.com",
          snippet: "a".repeat(12000),
        },
      ],
      summary: "Found",
    },
  );
  expect(search.output?.results).toBeDefined();
});
