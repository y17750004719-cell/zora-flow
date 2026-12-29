import type { StreamEvent } from "@zora/shared";

// Synthetic, non-identifying events matching the existing builtin, Codex and ACP streams.
const base = { runId: "synthetic-run", timestamp: "2026-01-01T00:00:00.000Z" };
const make = (toolName: string, call: string): StreamEvent[] => [
  { ...base, type: "message.delta", messageId: "m", delta: "开始。" },
  {
    ...base,
    type: "tool.started",
    toolCallId: call,
    toolName,
    input: { source: "synthetic" },
  },
  {
    ...base,
    type: "tool.started",
    toolCallId: call,
    toolName,
    input: { task: "example" },
  },
  {
    ...base,
    type: "tool.completed",
    toolCallId: call,
    toolName,
    outputSummary: "完成",
  },
  { ...base, type: "tool.started", toolCallId: call, toolName },
  {
    ...base,
    type: "tool.completed",
    toolCallId: call,
    toolName,
    outputSummary: "完成",
  },
  { ...base, type: "message.delta", messageId: "m", delta: "结果。" },
];
export const timelineReplays = {
  builtin: make("read_file", "builtin-tool"),
  codex: make("bash", "codex-tool"),
  acp: make("run_command", "acp-tool"),
};
