import { AIMessageChunk } from "@langchain/core/messages";
import { tool } from "langchain";
import { describe, expect, it } from "vitest";
import { z } from "zod/v4";

import { adaptDeepAgentStream } from "../../../apps/server/src/agent/stream-adapter.js";

async function collect(stream: AsyncIterable<unknown>) {
  const events: unknown[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const options = {
  conversationId: "conversation-1",
  runId: "run-1",
  sessionId: "session-1",
  now: () => "2026-10-18T00:00:00.000Z",
};

describe("adaptDeepAgentStream", () => {
  it("counts tool-only requests and summaries once, replacing streamed usage with the final sample", async () => {
    const usage = { input_tokens: 100, output_tokens: 10, total_tokens: 110 };
    const events = await collect(
      adaptDeepAgentStream({
        ...options,
        stream: (async function* () {
          yield {
            event: "on_chat_model_stream",
            run_id: "model1",
            data: { chunk: { usage_metadata: usage } },
          };
          yield {
            event: "on_chat_model_end",
            run_id: "model1",
            data: {
              output: { usage_metadata: usage, tool_calls: [{ id: "tool1" }] },
            },
          };
          yield {
            event: "on_chat_model_end",
            run_id: "model2",
            data: { output: { usage_metadata: usage } },
          };
          for (let i = 0; i < 2; i++)
            yield {
              event: "on_custom_event",
              name: "zora.usage.recorded",
              data: {
                id: "summary1",
                usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 },
              },
            };
        })(),
      }),
    );
    expect(events.at(-1)).toMatchObject({
      type: "run.completed",
      usage: { inputTokens: 220, outputTokens: 25, totalTokens: 245 },
    });
  });
  it.each(["failure", "cancel"])(
    "retains known partial usage after %s",
    async (kind) => {
      const controller = new AbortController();
      const events = await collect(
        adaptDeepAgentStream({
          ...options,
          signal: controller.signal,
          stream: (async function* () {
            yield {
              event: "on_chat_model_stream",
              run_id: "model1",
              data: {
                chunk: {
                  usage_metadata: { input_tokens: 100, output_tokens: 2 },
                },
              },
            };
            yield {
              event: "on_chat_model_stream",
              run_id: "model1",
              data: {
                chunk: {
                  usage_metadata: { input_tokens: 0, output_tokens: 3 },
                },
              },
            };
            if (kind === "failure") throw new Error("provider failed");
            controller.abort();
            yield {};
          })(),
        }),
      );
      expect(events.at(-1)).toMatchObject({
        type: kind === "cancel" ? "run.canceled" : "run.failed",
        usage: { inputTokens: 100, outputTokens: 5, totalTokens: 105 },
      });
    },
  );
  it("validates and deduplicates compaction events and suppresses summary tokens", async () => {
    const metadata = {
      beforeTokens: 180000,
      afterTokens: 64000,
      compactedMessageCount: 40,
      retainedMessageCount: 8,
      historyVersion: 1,
    };
    const events = await collect(
      adaptDeepAgentStream({
        ...options,
        stream: (async function* () {
          yield {
            event: "on_chat_model_stream",
            tags: ["zora:compaction"],
            data: { chunk: new AIMessageChunk("private summary") },
          };
          yield {
            event: "on_custom_event",
            name: "zora.context.compacted",
            run_id: "one",
            data: metadata,
          };
          yield {
            event: "on_custom_event",
            name: "zora.context.compacted",
            run_id: "one",
            data: metadata,
          };
          yield {
            event: "on_custom_event",
            name: "zora.context.compacted",
            data: { beforeTokens: -1 },
          };
        })(),
      }),
    );
    expect(events).toEqual([
      expect.objectContaining({ type: "run.started" }),
      expect.objectContaining({ type: "context.compacted", metadata }),
      expect.objectContaining({ type: "run.completed" }),
    ]);
  });
  it("suppresses raw critic output and counts only its explicit usage record", async () => {
    const usage = { inputTokens: 80, outputTokens: 20, totalTokens: 100 };
    const events = await collect(
      adaptDeepAgentStream({
        ...options,
        stream: (async function* () {
          const chunk = new AIMessageChunk({
            content: '[{"verdict":"private"}]',
            additional_kwargs: { reasoning_content: "internal" },
            response_metadata: {
              usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            },
          });
          for (const event of ["on_chat_model_stream", "on_chat_model_end"])
            yield {
              event,
              tags: ["zora:visual-critic"],
              run_id: "critic",
              data: { chunk, output: chunk },
            };
          yield {
            event: "on_custom_event",
            name: "zora.usage.recorded",
            data: { id: "critic-usage", kind: "critic", durationMs: 20, usage },
          };
        })(),
      }),
    );
    expect(events).toEqual([
      expect.objectContaining({ type: "run.started" }),
      expect.objectContaining({
        type: "run.completed",
        usage,
        performance: expect.objectContaining({
          requestCount: 1,
          usageByKind: { critic: usage },
          requests: [{ kind: "critic", latencyMs: 20 }],
        }),
      }),
    ]);
  });
  it("emits message deltas and a terminal completion for an SSE-style stream", async () => {
    const events = await collect(
      adaptDeepAgentStream({
        ...options,
        stream: (async function* () {
          yield {
            event: "on_chat_model_stream",
            data: {
              chunk: new AIMessageChunk({ content: "hello", id: "m-1" }),
            },
          };
        })(),
      }),
    );

    expect(events).toEqual([
      expect.objectContaining({ type: "run.started" }),
      expect.objectContaining({
        type: "message.delta",
        delta: "hello",
        messageId: "m-1",
      }),
      expect.objectContaining({ type: "run.completed" }),
    ]);
  });

  it("converts stream failures into a client-safe run.failed event", async () => {
    const events = await collect(
      adaptDeepAgentStream({
        ...options,
        stream: (async function* () {
          yield await Promise.reject(
            Object.assign(new Error("provider secret should not leak"), {
              status: 503,
            }),
          );
        })(),
      }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "run.failed",
      error: { code: "run_failed", details: { errorCode: "provider_5xx" } },
    });
    expect(
      events.some(
        (event) => (event as { type?: string }).type === "run.completed",
      ),
    ).toBe(false);
  });

  it("stops with run.canceled when the signal is aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const events = await collect(
      adaptDeepAgentStream({
        ...options,
        signal: controller.signal,
        stream: (async function* () {})(),
      }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "run.canceled",
      runId: "run-1",
    });
  });

  it("handles thinking blocks, tool lifecycle events, artifacts, and duplicates", async () => {
    const events = await collect(
      adaptDeepAgentStream({
        ...options,
        stream: (async function* () {
          yield {
            event: "on_chat_model_stream",
            data: {
              chunk: new AIMessageChunk({
                content: [
                  { type: "thinking", thinking: "plan" },
                  { type: "reasoning", reasoning: "response summary" },
                  { type: "text", text: "answer" },
                ],
                id: "m-array",
              }),
            },
          };
          yield {
            event: "on_tool_start",
            name: "generate_image",
            run_id: "tool-1",
            data: { input: { prompt: "sunrise" } },
          };
          yield {
            event: "on_tool_start",
            name: "generate_image",
            run_id: "tool-1",
            data: { input: { prompt: "duplicate" } },
          };
          yield {
            event: "on_tool_end",
            name: "generate_image",
            run_id: "tool-1",
            data: {
              output: JSON.stringify({
                assetId: "asset-1",
                height: 720,
                jobId: "job-1",
                canvasNodeId: "node-1",
                mimeType: "image/png",
                title: "Sunrise",
                url: "https://example.test/sunrise.png",
                width: 1280,
              }),
            },
          };
          yield {
            event: "on_tool_end",
            name: "generate_image",
            run_id: "tool-1",
            data: { output: "{}" },
          };
          yield {
            event: "on_chat_model_end",
            data: {
              output: new AIMessageChunk({ content: "fallback", id: "m-end" }),
            },
          };
        })(),
      }),
    );

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "thinking.delta",
          delta: "planresponse summary",
        }),
        expect.objectContaining({
          type: "message.delta",
          delta: "answer",
          messageId: "m-array",
        }),
        expect.objectContaining({ type: "tool.started", toolCallId: "tool-1" }),
        expect.objectContaining({
          type: "tool.completed",
          toolCallId: "tool-1",
          artifacts: [
            expect.objectContaining({
              type: "image",
              assetId: "asset-1",
              jobId: "job-1",
              canvasNodeId: "node-1",
              title: "Sunrise",
            }),
          ],
          output: {
            assetId: "asset-1",
            jobId: "job-1",
            canvasNodeId: "node-1",
            title: "Sunrise",
          },
        }),
        expect.objectContaining({
          type: "message.delta",
          delta: "fallback",
          messageId: "m-end",
        }),
      ]),
    );
    expect(
      events.filter(
        (event) => (event as { type?: string }).type === "tool.started",
      ),
    ).toHaveLength(1);
    expect(
      events.filter(
        (event) => (event as { type?: string }).type === "tool.completed",
      ),
    ).toHaveLength(1);
  });

  it("keeps the complete image task from a real tool-call event without leaking references", async () => {
    const input = {
      title: "Synthetic image",
      prompt: `${"Detailed brushwork. ".repeat(600)}\nFinal line.`,
      inputImages: ["asset:private-ref"],
      secret: "not-for-display",
    };
    const fixture = tool(async () => "Generated image.", {
      name: "generate_image",
      schema: z.object({ title: z.string(), prompt: z.string() }),
    });
    const events = await collect(
      adaptDeepAgentStream({
        ...options,
        stream: fixture.streamEvents(
          {
            type: "tool_call",
            id: "synthetic",
            name: fixture.name,
            args: input,
          },
          { version: "v2" },
        ),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.started",
        input: {
          title: input.title,
          prompt: input.prompt,
          inputImageCount: 1,
          hasInputVideo: false,
        },
      }),
    );
  });

  it("suppresses nested sub-agent artifacts and unwraps Command output", async () => {
    const command = JSON.stringify({
      assetId: "asset-2",
      title: "Nested image",
      url: "https://example.test/nested.png",
    });
    const generationDetails = {
      version: 1,
      medium: "video",
      preferenceMode: "manual",
      modelSource: "manual_preference",
      model: "fixture-video",
      submission: "queued",
      selected: { duration: 8 },
      effective: { duration: 8 },
      task: { inputImageCount: 1, hasInputVideo: false },
    };
    const events = await collect(
      adaptDeepAgentStream({
        ...options,
        stream: (async function* () {
          yield {
            event: "on_tool_start",
            name: "video_generate",
            run_id: "parent-1",
          };
          yield {
            event: "on_tool_start",
            name: "generate_video",
            run_id: "inner-1",
            data: {
              input: {
                prompt: "Cloud",
                inputImages: ["data:image/png;base64,secret"],
                connectionId: "secret-id",
              },
            },
          };
          yield {
            event: "on_tool_end",
            name: "generate_video",
            run_id: "inner-1",
            data: {
              output: JSON.stringify({
                videoUrl: "https://example.test/inner.mp4",
                generationDetails,
                providerMetadata: { private: "x".repeat(11000) },
              }),
            },
          };
          yield {
            event: "on_tool_end",
            name: "video_generate",
            run_id: "parent-1",
            data: {
              output: {
                lg_name: "Command",
                update: {
                  messages: [{ kwargs: { content: command } }],
                },
              },
            },
          };
        })(),
      }),
    );

    const completed = events.filter(
      (event) => (event as { type?: string }).type === "tool.completed",
    ) as Array<{ artifacts?: unknown[]; toolCallId: string }>;
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.started",
        toolCallId: "inner-1",
        input: { prompt: "Cloud", inputImageCount: 1, hasInputVideo: false },
      }),
    );
    expect(
      completed.find((event) => event.toolCallId === "inner-1"),
    ).toHaveProperty("output", { generationDetails });
    expect(
      completed.find((event) => event.toolCallId === "inner-1")?.artifacts,
    ).toBeUndefined();
    expect(
      completed.find((event) => event.toolCallId === "parent-1")?.artifacts,
    ).toEqual([expect.objectContaining({ type: "image", assetId: "asset-2" })]);
  });
});

it.each(["image_search", "link_preview"])(
  "retains structured %s results up to 48 KiB",
  async (name) => {
    const images = Array.from({ length: 12 }, (_, id) => ({
      id: String(id),
      imageUrl: `https://reference.test/${"q".repeat(1000)}`,
      proxyToken: "fixture",
    }));
    const output = { url: "https://source.test/page", images };
    expect(Buffer.byteLength(JSON.stringify(output))).toBeGreaterThan(10240);
    const events = await collect(
      adaptDeepAgentStream({
        ...options,
        stream: (async function* () {
          yield {
            event: "on_tool_end",
            name,
            run_id: "reference-tool",
            data: { output },
          };
          yield {
            event: "on_tool_end",
            name,
            run_id: "oversized-tool",
            data: { output: { ...output, huge: "x".repeat(48 * 1024) } },
          };
        })(),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.completed",
        toolCallId: "reference-tool",
        output,
        artifacts: undefined,
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.completed",
        toolCallId: "oversized-tool",
        output: undefined,
      }),
    );
  },
);

it("T25 keeps the creative rules in the static prompt before dynamic context", async () => {
  const { readFile } = await import("node:fs/promises");
  const prompt = await readFile("src/agent/prompts/zora-main.ts", "utf8");
  const agent = await readFile("src/agent/deep-agent.ts", "utf8");
  expect(prompt).toContain("## 过程说明、技能与交付汇报");
  expect(prompt).not.toContain("${");
  expect(agent.indexOf("let systemPrompt = ZORA_SYSTEM_PROMPT")).toBeLessThan(
    agent.indexOf("systemPrompt +="),
  );
});

it("passes a validated visual check to the matching image result after the tool completes", async () => {
  const events = await collect(
    adaptDeepAgentStream({
      ...options,
      stream: (async function* () {
        yield {
          event: "on_tool_end",
          name: "generate_image",
          run_id: "tool-run",
          data: {
            tool_call_id: "original-call",
            output: JSON.stringify({
              url: "https://example.com/a.png",
              mimeType: "image/png",
              width: 1,
              height: 1,
              summary: "done",
            }),
          },
        };
        yield {
          event: "on_custom_event",
          name: "zora.visual_check.recorded",
          data: {
            toolCallId: "original-call",
            visualCheck: {
              status: "skipped",
              skipReason: "timeout",
              passedChecks: ["Bearer secret /Users/example/file"],
            },
          },
        };
      })(),
    }),
  );
  const completed = events.filter(
    (event): event is { type: string; output?: Record<string, unknown> } =>
      typeof event === "object" &&
      event !== null &&
      "type" in event &&
      event.type === "tool.completed",
  );
  expect(completed).toHaveLength(2);
  expect(completed[0]).toHaveProperty("artifacts");
  expect(completed[1]).not.toHaveProperty("artifacts");
  const { createAssistantBlockAccumulator } = await import(
    "../../../apps/server/src/ws/stream-accumulator.js"
  );
  const { normalizeStreamEvent } = await import("@zora/shared");
  const accumulator = createAssistantBlockAccumulator();
  for (const event of completed) {
    const parsed = normalizeStreamEvent(event);
    if (parsed) accumulator.applyEvent(parsed);
  }
  expect(accumulator.assistantBlocks[0]).toMatchObject({
    artifacts: expect.any(Array),
    output: { visualCheck: { status: "skipped" } },
  });
  expect(completed[1]?.output?.visualCheck).toMatchObject({
    status: "skipped",
    skipReason: "timeout",
  });
  expect(JSON.stringify(completed[1])).not.toContain("secret");
  expect(JSON.stringify(completed[1])).not.toContain("/Users/example");
});

it("provides bounded redacted suggestions without side effects", async () => {
  const { createSuggestNextStepsTool } = await import(
    "../../../apps/server/src/agent/tools/suggest-next-steps.js"
  );
  const result = await createSuggestNextStepsTool().invoke({
    suggestions: [
      { label: "调整光线", prompt: "请调整画面光线 Bearer secret" },
    ],
  });
  expect(result).toMatchObject({
    ok: true,
    suggestions: [{ id: "sug-1", label: "调整光线" }],
  });
  expect(JSON.stringify(result)).not.toContain("secret");
  await expect(
    createSuggestNextStepsTool().invoke({ suggestions: [] }),
  ).rejects.toThrow();
});

it("marks streamed builtin narration from actual tool calls and leaves the final answer final", async () => {
  const { AIMessage } = await import("@langchain/core/messages");
  const events = await collect(
    adaptDeepAgentStream({
      ...options,
      stream: (async function* () {
        yield {
          event: "on_chat_model_stream",
          data: { chunk: new AIMessageChunk({ id: "first", content: "准备" }) },
        };
        yield {
          event: "on_chat_model_end",
          data: {
            output: new AIMessage({
              id: "first",
              content: "准备",
              tool_calls: [{ name: "read_file", args: {}, id: "call" }],
            }),
          },
        };
        yield {
          event: "on_chat_model_stream",
          data: { chunk: new AIMessageChunk({ id: "last", content: "完成" }) },
        };
        yield {
          event: "on_chat_model_end",
          data: {
            output: new AIMessage({
              id: "last",
              content: "完成",
              tool_calls: [
                { name: "suggest_next_steps", args: {}, id: "suggest" },
              ],
            }),
          },
        };
      })(),
    }),
  );
  expect(
    events.filter(
      (event) =>
        typeof event === "object" &&
        event !== null &&
        "type" in event &&
        event.type === "message.phase",
    ),
  ).toEqual([
    expect.objectContaining({ messageId: "first", phase: "progress" }),
    expect.objectContaining({ messageId: "last", phase: "final" }),
  ]);
});

it("keeps text and reasoning in mixed tool chunks and only backfills unstreamed thinking", async () => {
  const events = await collect(
    adaptDeepAgentStream({
      ...options,
      stream: (async function* () {
        const calls = [{ name: "view_images", args: {}, id: "view" }];
        const chunks = [
          new AIMessageChunk({
            id: "mixed",
            content: "我先",
            additional_kwargs: { reasoning_content: "分析参考图。" },
          }),
          new AIMessageChunk({
            id: "mixed",
            content: "查看参考图。",
            tool_calls: calls,
            additional_kwargs: { reasoning_content: "确认画面细节。" },
          }),
          new AIMessageChunk({ id: "mixed", content: "", tool_calls: calls }),
        ];
        for (const chunk of chunks) {
          yield { event: "on_chat_model_stream", data: { chunk } };
        }
        yield {
          event: "on_chat_model_end",
          data: {
            output: new AIMessageChunk({
              id: "mixed",
              content: "我先查看参考图。",
              tool_calls: calls,
              additional_kwargs: {
                reasoning_content: "分析参考图。确认画面细节。",
              },
            }),
          },
        };
        const fallback = new AIMessageChunk({
          id: "fallback",
          content: [
            { type: "text", text: "原生思考", thought: true },
            { type: "reasoning", reasoning: "补充思考", text: "内部文本" },
            { type: "text", text: "已经完成。" },
          ],
          additional_kwargs: { reasoning_content: "重复的内部文本" },
        });
        yield { event: "on_chat_model_end", data: { output: fallback } };
        yield { event: "on_chat_model_end", data: { output: fallback } };
        yield {
          event: "on_chat_model_end",
          data: {
            output: new AIMessageChunk({
              id: "deepseek-end",
              content: "最终交付。",
              additional_kwargs: { reasoning_content: "仅结束时返回。" },
            }),
          },
        };
      })(),
    }),
  );
  expect(
    events.filter(
      (event) =>
        typeof event === "object" &&
        event !== null &&
        "type" in event &&
        ["thinking.delta", "message.delta", "message.phase"].includes(
          String(event.type),
        ),
    ),
  ).toMatchObject([
    { type: "thinking.delta", messageId: "mixed", delta: "分析参考图。" },
    { type: "message.delta", messageId: "mixed", delta: "我先" },
    { type: "thinking.delta", messageId: "mixed", delta: "确认画面细节。" },
    { type: "message.delta", messageId: "mixed", delta: "查看参考图。" },
    { type: "message.phase", messageId: "mixed", phase: "progress" },
    {
      type: "thinking.delta",
      messageId: "fallback",
      delta: "原生思考补充思考",
    },
    { type: "message.delta", messageId: "fallback", delta: "已经完成。" },
    { type: "message.phase", messageId: "fallback", phase: "final" },
    {
      type: "thinking.delta",
      messageId: "deepseek-end",
      delta: "仅结束时返回。",
    },
    { type: "message.delta", messageId: "deepseek-end", delta: "最终交付。" },
    { type: "message.phase", messageId: "deepseek-end", phase: "final" },
  ]);
});
