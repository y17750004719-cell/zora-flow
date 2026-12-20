import { expect, it } from "vitest";
import { PerformanceMetricsCollector } from "../../../apps/server/src/agent/performance-metrics.js";

it("times the first visible text, excludes failed retries, and keeps the latest 20 successful samples", () => {
  let time = 0;
  const collector = new PerformanceMetricsCollector(() => time);
  collector.observe({ event: "on_chat_model_start", run_id: "failed" });
  collector.observe({ event: "on_chat_model_error", run_id: "failed" });
  for (let i = 0; i < 21; i++) {
    const id = `request-${i}`;
    time = i * 1000;
    collector.observe({ event: "on_chat_model_start", run_id: id });
    time += 10;
    collector.observe({
      event: "on_chat_model_stream",
      run_id: id,
      data: {
        chunk: {
          content: [
            { type: "thinking", text: "private" },
            { type: "text", thought: true, text: "private" },
          ],
        },
      },
    });
    time += 30;
    collector.observe({
      event: "on_chat_model_stream",
      run_id: id,
      data: { chunk: { content: "answer" } },
    });
    time += 100;
    const end = {
      event: "on_chat_model_end",
      run_id: id,
      data: {
        output: { usage_metadata: { input_tokens: 100, output_tokens: 20 } },
      },
    };
    collector.observe(end);
    collector.observe(end);
  }
  const result = collector.snapshot();
  expect(result.requestCount).toBe(21);
  expect(result.usageSampleCount).toBe(21);
  expect(result.requests).toHaveLength(20);
  expect(result.requests[0]).toMatchObject({
    kind: "main",
    latencyMs: 140,
    timeToFirstTokenMs: 40,
    outputTokens: 20,
    outputStreamMs: 130,
  });
});

it("tracks subagents, summaries with missing usage, and non-streaming calls without inventing TTFT", () => {
  let time = 0;
  const collector = new PerformanceMetricsCollector(() => time);
  collector.observe({ event: "on_tool_start", run_id: "task", name: "task" });
  collector.observe({
    event: "on_chat_model_start",
    run_id: "sub",
    parent_ids: ["task"],
  });
  time = 50;
  collector.observe({ event: "on_chat_model_end", run_id: "sub" });
  collector.observe({
    event: "on_custom_event",
    name: "zora.usage.recorded",
    data: { id: "summary", durationMs: 200 },
  });
  collector.observe({
    event: "on_chat_model_start",
    run_id: "internal",
    tags: ["zora:compaction"],
  });
  collector.observe({
    event: "on_chat_model_end",
    run_id: "internal",
    tags: ["zora:compaction"],
  });
  const result = collector.snapshot();
  expect(result.requestCount).toBe(2);
  expect(result.usageSampleCount).toBe(0);
  expect(result.requests).toEqual([
    { kind: "subagent", latencyMs: 50 },
    { kind: "summary", latencyMs: 200 },
  ]);
});

it("keeps critic latency and usage separate from main and summary samples", () => {
  const collector = new PerformanceMetricsCollector(() => 0);
  const usage = { inputTokens: 40, outputTokens: 10, totalTokens: 50 };
  collector.observe({
    event: "on_chat_model_start",
    run_id: "critic-model",
    tags: ["zora:visual-critic"],
  });
  collector.observe({
    event: "on_chat_model_end",
    run_id: "critic-model",
    tags: ["zora:visual-critic"],
  });
  const record = {
    event: "on_custom_event",
    name: "zora.usage.recorded",
    data: { kind: "critic", id: "sample", durationMs: 40, usage },
  };
  collector.observe(record);
  collector.observe(record);
  expect(collector.snapshot()).toMatchObject({
    requestCount: 1,
    usageSampleCount: 1,
    usageByKind: { critic: usage },
    requests: [{ kind: "critic", latencyMs: 40 }],
  });
});

it("unions parallel tool intervals without mistaking a parent and its child for parallel tools", () => {
  let time = 0;
  const collector = new PerformanceMetricsCollector(() => time);
  collector.observe({ event: "on_tool_start", run_id: "parent", name: "task" });
  time = 10;
  collector.observe({
    event: "on_tool_start",
    run_id: "first",
    name: "search",
    parent_ids: ["parent"],
  });
  time = 20;
  collector.observe({
    event: "on_tool_start",
    run_id: "second",
    name: "search",
    parent_ids: ["parent"],
  });
  time = 60;
  collector.observe({ event: "on_tool_end", run_id: "first" });
  time = 70;
  collector.observe({ event: "on_tool_end", run_id: "second" });
  time = 100;
  collector.observe({ event: "on_tool_end", run_id: "parent" });
  const result = collector.snapshot();
  expect(result.toolLatencies.search).toEqual({
    avgMs: 50,
    maxMs: 50,
    callCount: 2,
    parallel: true,
    totalWallTimeMs: 60,
  });
  expect(result.toolLatencies.task?.parallel).toBe(false);
  expect(result.toolTotalMs).toBe(200);
  expect(result.toolWallTimeMs).toBe(100);
});

it("does not infer generation speed from a single buffered output chunk", () => {
  let time = 0;
  const collector = new PerformanceMetricsCollector(() => time);
  collector.observe({ event: "on_chat_model_start", run_id: "buffered" });
  time = 5000;
  collector.observe({
    event: "on_chat_model_stream",
    run_id: "buffered",
    data: { chunk: { content: "whole response" } },
  });
  time++;
  collector.observe({
    event: "on_chat_model_end",
    run_id: "buffered",
    data: {
      output: { usage_metadata: { input_tokens: 100, output_tokens: 100 } },
    },
  });
  expect(collector.snapshot().requests).toEqual([
    { kind: "main", latencyMs: 5001, timeToFirstTokenMs: 5000 },
  ]);
});
