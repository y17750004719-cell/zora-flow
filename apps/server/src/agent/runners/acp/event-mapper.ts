// Adapted from stablyai/orca src/main/acp/timeline/acp-context-usage.ts
// and src/main/acp/timeline/acp-session-update.ts
// Source revision: d79403de. MIT License, Copyright (c) 2026 Lovecast Inc.
import { streamEventSchema } from "@zora/shared";
import { z } from "zod";

const textChunk = z.object({
  content: z.object({ type: z.literal("text"), text: z.string() }),
});
const toolUpdate = z.object({
  toolCallId: z.string().min(1),
  title: z.string().optional(),
  name: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
});
const usageUpdate = z.object({
  used: z.number().int().nonnegative().safe(),
  size: z.number().int().positive().safe(),
});

/** Map only protocol facts; do not expose raw tool input or output as it may contain credentials. */
export function createAcpEventMapper(
  runId: string,
  agentId: string,
  messageId: string,
  consumeMcpToolStart?: (name: string) => boolean,
) {
  const names = new Map<string, string>();
  const completed = new Set<string>();
  const canvasCalls = new Map<string, string>();
  return (update: unknown) => {
    const envelope = z
      .object({ sessionUpdate: z.string() })
      .passthrough()
      .safeParse(update);
    if (!envelope.success) return undefined;
    const value = envelope.data;
    const base = { runId, timestamp: new Date().toISOString() };
    let event: unknown;
    if (
      value.sessionUpdate === "agent_message_chunk" ||
      value.sessionUpdate === "agent_thought_chunk"
    ) {
      const text = textChunk.safeParse(value);
      if (text.success)
        event = {
          ...base,
          type:
            value.sessionUpdate === "agent_message_chunk"
              ? "message.delta"
              : "thinking.delta",
          messageId,
          delta: text.data.content.text,
        };
    } else if (value.sessionUpdate === "usage_update") {
      const usage = usageUpdate.safeParse(value);
      if (usage.success)
        event = {
          ...base,
          type: "context.updated",
          status: {
            route: agentId,
            tokens: usage.data.used,
            capacity: usage.data.size,
            inputBudget: usage.data.size,
            outputReserve: 0,
            capacitySource: "sdk",
            source: "provider-based",
            updatedAt: base.timestamp,
          },
        };
    } else if (
      value.sessionUpdate === "tool_call" ||
      value.sessionUpdate === "tool_call_update"
    ) {
      const call = toolUpdate.safeParse(value);
      if (call.success) {
        const { toolCallId, status } = call.data;
        const name = call.data.name || names.get(toolCallId) || "tool";
        names.set(toolCallId, name);
        const canvas =
          /^mcp__zora_canvas__([a-z][a-z0-9_]*)$/.exec(name)?.[1] ??
          canvasCalls.get(toolCallId);
        if (canvas) {
          canvasCalls.set(toolCallId, canvas);
          if (status === "completed" || status === "failed") {
            const delivered = consumeMcpToolStart?.(canvas);
            if (status === "failed" && !delivered)
              return {
                ...base,
                type: "tool.completed" as const,
                toolCallId,
                toolName: canvas,
                outputSummary: "智能体无法调用画布工具。",
              };
          }
          return undefined;
        }
        if (value.sessionUpdate === "tool_call")
          event = {
            ...base,
            type: "tool.started",
            toolCallId,
            toolName: name.slice(0, 100),
          };
        if (
          (status === "completed" || status === "failed") &&
          !completed.has(toolCallId)
        ) {
          completed.add(toolCallId);
          event = {
            ...base,
            type: "tool.completed",
            toolCallId,
            toolName: name.slice(0, 100),
            ...(status === "failed" ? { outputSummary: "工具调用失败。" } : {}),
          };
        }
      }
    }
    const parsed = streamEventSchema.safeParse(event);
    return parsed.success ? parsed.data : undefined;
  };
}
