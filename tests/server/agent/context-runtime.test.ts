import {
  AIMessage,
  AIMessageChunk,
  type BaseMessage,
  HumanMessage,
} from "@langchain/core/messages";
import { ChatGenerationChunk } from "@langchain/core/outputs";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { MemorySaver } from "@langchain/langgraph";
import type { StreamEvent } from "@zora/shared";
import { type AgentMiddleware, createAgent, createMiddleware } from "langchain";
import { afterEach, expect, it, vi } from "vitest";
import { createContextMiddleware } from "../../../apps/server/src/agent/compaction.js";
import { adaptDeepAgentStream } from "../../../apps/server/src/agent/stream-adapter.js";
import { contextConfig } from "../../../apps/server/src/config/context-config.js";
import { structuredLogger } from "../../../apps/server/src/utils/structured-logger.js";

class Model extends FakeListChatModel {
  inputs: BaseMessage[][] = [];
  chats = 0;
  failCalls = 0;
  stallSummary = false;
  usage = true;
  override bindTools() {
    return this;
  }
  override async _generate(
    messages: BaseMessage[],
    options?: { signal?: AbortSignal },
  ) {
    this.inputs.push(messages);
    const summary = String(messages[0]?.content).startsWith("请总结");
    if (summary && this.stallSummary)
      await new Promise((_resolve, reject) => {
        const aborted = () =>
          reject(options?.signal?.reason ?? new Error("Aborted"));
        if (options?.signal?.aborted) aborted();
        else
          options?.signal?.addEventListener("abort", aborted, { once: true });
      });
    if (!summary && ++this.chats <= this.failCalls)
      throw Object.assign(new Error("maximum context length exceeded"), {
        code: "context_length_exceeded",
      });
    const text = summary
      ? "目标：继续生成红色海报。任务 job-123 未完成。"
      : "回答";
    const message = new AIMessage(text);
    if (this.usage)
      message.response_metadata = {
        usage: { input_tokens: 500, output_tokens: 10, total_tokens: 510 },
      };
    return { generations: [{ message, text }] };
  }
  override async *_streamResponseChunks(messages: BaseMessage[]) {
    const result = await this._generate(messages);
    const generation = result.generations[0];
    if (!generation) throw new Error("Missing test generation");
    yield new ChatGenerationChunk({
      message: new AIMessageChunk({
        content: generation.text,
        response_metadata: generation.message.response_metadata,
      }),
      text: generation.text,
    });
  }
}
const config = { configurable: { thread_id: "test" }, version: "v2" as const };
function build(
  model: Model,
  saver: MemorySaver,
  capacity: number | null = 20000,
  extra = false,
  systemPrompt = "system",
  policy = contextConfig(),
) {
  const vision = createMiddleware({
    name: "testVision",
    wrapModelCall: (request, handler) =>
      handler({
        ...request,
        messages: [
          ...request.messages,
          new HumanMessage({
            content: [
              { type: "image_url", image_url: "data:image/png;base64,abc" },
            ],
            additional_kwargs: { loomic_request_only: true },
          }),
        ],
      }),
  });
  return createAgent({
    model,
    systemPrompt,
    checkpointer: saver,
    middleware: [
      ...(extra ? [vision] : []),
      createContextMiddleware({
        model,
        config: {
          ...policy,
          fallbackBuffer: 1000,
          retainedMessageBudget: 1000,
        },
        resolved: {
          route: `gateway/model:${capacity ?? "unknown"}`,
          profile: capacity === null ? {} : { contextWindow: capacity },
          source: capacity === null ? "unknown" : "configuration",
        },
      }),
    ] as AgentMiddleware[],
  });
}
async function collect(
  agent: ReturnType<typeof build>,
  messages: BaseMessage[],
  signal?: AbortSignal,
) {
  const events: StreamEvent[] = [];
  for await (const event of adaptDeepAgentStream({
    conversationId: "c",
    sessionId: "s",
    runId: "r",
    ...(signal ? { signal } : {}),
    stream: agent.streamEvents(
      { messages },
      { ...config, ...(signal ? { signal } : {}) },
    ),
  }))
    events.push(event);
  return events;
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each([
  { capacity: 1048576, userLimit: 256000, limit: 204800 },
  { capacity: 128000, userLimit: 256000, limit: 102400 },
  { capacity: 8192, userLimit: 256000, limit: 6349 },
  { capacity: null, userLimit: 256000, limit: 204800 },
  { capacity: 1048576, userLimit: 128000, limit: 102400 },
])(
  "compacts at the local policy for $capacity capacity and $userLimit user limit",
  async ({ capacity, userLimit, limit }) => {
    const model = new Model({ responses: [] });
    model.usage = false;
    const saver = new MemorySaver();
    const info = vi.spyOn(structuredLogger, "info");
    const warn = vi.spyOn(structuredLogger, "warn");
    const policy = contextConfig({
      LOOMIC_USER_CONTEXT_LIMIT: String(userLimit),
    });
    const agent = build(model, saver, capacity, false, "system", policy);
    const below = await collect(agent, [
      new HumanMessage("x".repeat(Math.floor((limit / 1.1) * 4 * 0.95))),
    ]);
    expect(below.some((event) => event.type === "context.compacted")).toBe(
      false,
    );
    expect(below.at(-1)?.type).toBe("run.completed");
    const above = await collect(agent, [
      new HumanMessage("x".repeat(Math.ceil((limit / 1.1) * 4 * 0.1))),
      new HumanMessage("continue"),
    ]);
    expect(above.some((event) => event.type === "context.compacted")).toBe(
      true,
    );
    expect(above.at(-1)?.type).toBe("run.completed");
    const expected = {
      capacity: Math.min(userLimit, capacity ?? userLimit),
      userLimit,
      inputBudget: limit,
      thresholdRatio: 0.8,
      limitedByUser: capacity === null || userLimit < capacity,
      capacitySource: capacity === null ? "unknown" : "configuration",
      ...(capacity === null ? {} : { modelCapacity: capacity }),
    };
    expect(
      above.find((event) => event.type === "context.updated"),
    ).toMatchObject({ status: expected });
    const saved = await saver.getTuple(config);
    expect(saved?.checkpoint.channel_values._contextMeter).toMatchObject({
      status: expected,
    });
    if (capacity === null)
      expect(saved?.checkpoint.channel_values._contextMeter).not.toHaveProperty(
        "status.modelCapacity",
      );
    if (capacity !== null && capacity > userLimit)
      expect(info).toHaveBeenCalledWith(
        "context.user_limit_applied",
        expect.objectContaining({ userLimit, effectiveLimit: limit }),
      );
    if (capacity !== null && capacity < userLimit)
      expect(warn).toHaveBeenCalledWith(
        "context.user_limit_exceeds_model",
        expect.objectContaining({ userLimit, modelCapacity: capacity }),
      );
  },
);
it("anchors to provider input, saves totals and removes temporary images from the idle next request", async () => {
  const model = new Model({ responses: [] });
  const saver = new MemorySaver();
  const events = await collect(build(model, saver, 20000, true), [
    new HumanMessage("go"),
  ]);
  const statuses = events.filter((event) => event.type === "context.updated");
  expect(statuses[0]).toMatchObject({ status: { source: "estimate" } });
  expect(statuses[1]).toMatchObject({
    status: {
      source: "provider-based",
      lastProviderUsage: { inputTokens: 500 },
    },
  });
  expect(statuses[2]?.status.tokens).toBeLessThan(
    statuses[1]?.status.tokens ?? 0,
  );
  expect(statuses[1]?.status.breakdown?.temporary).toBeGreaterThan(0);
  expect(statuses[2]?.status.breakdown?.temporary).toBe(0);
  expect(statuses[2]?.status.breakdown?.total).toBe(
    (statuses[1]?.status.breakdown?.total ?? 0) -
      (statuses[1]?.status.breakdown?.temporary ?? 0),
  );
  expect(events.at(-1)).toMatchObject({
    type: "run.completed",
    usage: { inputTokens: 500, outputTokens: 10 },
  });
  const saved = await saver.getTuple(config);
  expect(saved?.checkpoint.channel_values._contextMeter).toMatchObject({
    status: { source: "provider-based" },
    temporaryTokens: 0,
  });
  expect(
    JSON.stringify(saved?.checkpoint.channel_values.messages),
  ).not.toContain("base64");
});
it("switches from a large window to a small route and persists a validated summary", async () => {
  const saver = new MemorySaver();
  const big = new Model({ responses: [] });
  big.usage = false;
  await collect(build(big, saver, 200000), [
    new HumanMessage("历史目标 ".repeat(7000)),
  ]);
  expect(big.inputs).toHaveLength(1);
  const small = new Model({ responses: [] });
  small.usage = false;
  const events = await collect(build(small, saver, 20000), [
    new HumanMessage("switch model"),
  ]);
  expect(events.some((event) => event.type === "context.compacted")).toBe(true);
  expect(events.at(-1)?.type).toBe("run.completed");
  expect(JSON.stringify(small.inputs.at(-1))).toContain("switch model");
  expect(JSON.stringify(small.inputs.at(-1))).not.toContain(
    "历史目标 历史目标",
  );
  expect(
    events.find((event) => event.type === "context.updated"),
  ).toMatchObject({
    status: { source: "estimate", route: "gateway/model:20000" },
  });
  const snapshot = events.find((event) => event.type === "context.updated");
  expect(snapshot?.status.breakdown?.summary).toBeGreaterThan(0);
});

it("invalidates a provider anchor and remeasures when switching to a larger route", async () => {
  const saver = new MemorySaver();
  const small = new Model({ responses: [] });
  await collect(build(small, saver, 8192), [new HumanMessage("first")]);
  const events = await collect(
    build(new Model({ responses: [] }), saver, 1048576),
    [new HumanMessage("second")],
  );
  expect(events.some((event) => event.type === "context.compacted")).toBe(
    false,
  );
  expect(
    events.find((event) => event.type === "context.updated"),
  ).toMatchObject({
    status: {
      source: "estimate",
      route: "gateway/model:1048576",
      breakdown: { source: "estimated" },
    },
  });
});
it("rejects one oversized user turn before sending it or looping", async () => {
  const model = new Model({ responses: [] });
  const events = await collect(build(model, new MemorySaver()), [
    new HumanMessage("x".repeat(100000)),
  ]);
  expect(events.at(-1)).toMatchObject({
    type: "run.failed",
    error: { message: expect.stringContaining("可用空间") },
  });
  expect(model.inputs).toHaveLength(0);
});
it("checks the reduced context before model invocation and leaves original messages intact on failure", async () => {
  const model = new Model({ responses: [] });
  const saver = new MemorySaver();
  const events = await collect(build(model, saver), [
    new HumanMessage("old goal".repeat(4000)),
    new HumanMessage("x".repeat(100000)),
  ]);
  expect(events.at(-1)?.type).toBe("run.failed");
  expect(model.chats).toBe(0);
  const saved = await saver.getTuple(config);
  expect(saved?.checkpoint.channel_values._summarizationEvent).toBeUndefined();
  expect(JSON.stringify(saved?.checkpoint.channel_values.messages)).toContain(
    "old goalold goal",
  );
});
it.each([1, 2])(
  "bounds provider-confirmed overflow recovery to one retry (%s failures)",
  async (failCalls) => {
    const model = new Model({ responses: [] });
    model.failCalls = failCalls;
    const events = await collect(build(model, new MemorySaver()), [
      new HumanMessage("old details ".repeat(100)),
      new AIMessage("old result"),
      new HumanMessage("continue"),
    ]);
    expect(model.chats).toBe(2);
    expect(events.at(-1)?.type).toBe(
      failCalls === 1 ? "run.completed" : "run.failed",
    );
    expect(
      events.filter((event) => event.type === "context.compacted"),
    ).toHaveLength(1);
    if (failCalls === 1)
      expect(events.at(-1)).toMatchObject({
        usage: { inputTokens: 1000, outputTokens: 20, totalTokens: 1020 },
      });
  },
);

it("restarts and compacts a second time without replaying discarded history", async () => {
  const saver = new MemorySaver();
  const model = new Model({ responses: [] });
  model.usage = false;
  await collect(build(model, saver), [
    new HumanMessage("first-history ".repeat(6000)),
    new HumanMessage("continue"),
  ]);
  const events = await collect(build(model, saver), [
    new HumanMessage("second-history ".repeat(6000)),
    new HumanMessage("next"),
  ]);
  expect(events.at(-1)?.type).toBe("run.completed");
  expect(
    events.find((event) => event.type === "context.compacted"),
  ).toMatchObject({ metadata: { historyVersion: 2 } });
  const request = JSON.stringify(model.inputs.at(-1));
  expect(request).not.toContain("first-history");
  expect(request).not.toContain("second-history");
  const checkpoint = await saver.getTuple(config);
  expect(
    JSON.stringify(checkpoint?.checkpoint.channel_values.messages),
  ).toContain("first-history");
  expect(
    model.inputs.every((messages) => !JSON.stringify(messages).includes("�")),
  ).toBe(true);
});

it("keeps usage and request metrics aligned over 110 graph turns with repeated compaction", async () => {
  const saver = new MemorySaver();
  const model = new Model({ responses: [] });
  let agent = build(model, saver, 8192);
  let totalInput = 0;
  let totalOutput = 0;
  let requests = 0;
  let compactions = 0;
  for (let turn = 0; turn < 110; turn++) {
    // Recreate the graph midway to verify that checkpoint state, not closures, owns history.
    if (turn === 55) agent = build(model, saver, 8192);
    const events = await collect(agent, [
      new HumanMessage(`第 ${turn} 轮：${"保留目标和任务状态。".repeat(80)}`),
    ]);
    const completed = events.at(-1);
    if (completed?.type !== "run.completed")
      throw new Error(`Turn ${turn} did not complete: ${completed?.type}`);
    expect(completed.performance?.requestCount).toBeGreaterThan(0);
    expect(completed.performance?.usageSampleCount).toBe(
      completed.performance?.requestCount,
    );
    totalInput += completed.usage?.inputTokens ?? 0;
    totalOutput += completed.usage?.outputTokens ?? 0;
    requests += completed.performance?.requestCount ?? 0;
    compactions += events.filter(
      (event) => event.type === "context.compacted",
    ).length;
    expect(totalInput).toBe(model.inputs.length * 500);
    expect(totalOutput).toBe(model.inputs.length * 10);
    expect(requests).toBe(model.inputs.length);
    const status = events
      .filter((event) => event.type === "context.updated")
      .at(-1);
    expect(status?.status.tokens).toBeLessThan(status?.status.inputBudget ?? 0);
  }
  expect(model.chats).toBe(110);
  expect(compactions).toBeGreaterThan(1);
  const checkpoint = await saver.getTuple(config);
  expect(checkpoint?.checkpoint.channel_values.messages).toHaveLength(220);
  expect(checkpoint?.checkpoint.channel_values._contextUsage).toMatchObject({
    inputTokens: totalInput,
    outputTokens: totalOutput,
    totalTokens: totalInput + totalOutput,
  });
}, 30_000);

it("invalidates a provider anchor when the assembled system prefix changes", async () => {
  const saver = new MemorySaver();
  const model = new Model({ responses: [] });
  await collect(build(model, saver), [new HumanMessage("one")]);
  const events = await collect(
    build(model, saver, 20000, false, "changed system and tools policy"),
    [new HumanMessage("two")],
  );
  expect(
    events.find((event) => event.type === "context.updated"),
  ).toMatchObject({ status: { source: "estimate" } });
});

it.each(["timeout", "cancel"])(
  "preserves history and stops chat invocation on summary %s",
  async (kind) => {
    vi.stubEnv(
      "LOOMIC_SUMMARY_TIMEOUT_MS",
      kind === "timeout" ? "30" : "60000",
    );
    const saver = new MemorySaver();
    const model = new Model({ responses: [] });
    model.stallSummary = true;
    const controller = new AbortController();
    const timer =
      kind === "cancel" ? setTimeout(() => controller.abort(), 30) : undefined;
    const events = await collect(
      build(model, saver),
      [
        new HumanMessage("中😀文历史 ".repeat(10000)),
        new HumanMessage("continue"),
      ],
      controller.signal,
    );
    if (timer) clearTimeout(timer);
    expect(events.at(-1)).toMatchObject(
      kind === "cancel"
        ? { type: "run.canceled" }
        : {
            type: "run.failed",
            error: { message: expect.stringContaining("超时") },
          },
    );
    expect(model.chats).toBe(0);
    expect(
      JSON.stringify(
        (await saver.getTuple(config))?.checkpoint.channel_values.messages,
      ),
    ).toContain("中😀文历史");
  },
);
