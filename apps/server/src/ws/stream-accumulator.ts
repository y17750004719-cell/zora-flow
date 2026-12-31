import type { ContentBlock, StreamEvent, ToolBlock } from "@zora/shared";
import { accountSwitchNotice, compactionNotice } from "@zora/shared";
import type { TerminalStreamEvent } from "./types.js";

export function createAssistantBlockAccumulator() {
  const assistantText: string[] = [];
  const assistantBlocks: ContentBlock[] = [];
  function applyEvent(normalizedEvent: StreamEvent) {
    // Accumulate content for server-side persistence
    const lastBlock = assistantBlocks.at(-1);
    const eventTime = Date.parse(normalizedEvent.timestamp);
    if (
      lastBlock?.type === "thinking" &&
      lastBlock.startedAt !== undefined &&
      ["message.delta", "tool.started", "tool.completed"].includes(
        normalizedEvent.type,
      )
    ) {
      lastBlock.durationMs = Math.max(0, eventTime - lastBlock.startedAt);
    }
    if (normalizedEvent.type === "context.updated") {
      const block = {
        type: "context_status" as const,
        status: normalizedEvent.status,
      };
      const index = assistantBlocks.findIndex(
        (item) => item.type === "context_status",
      );
      if (index < 0) assistantBlocks.unshift(block);
      else assistantBlocks[index] = block;
    } else if (normalizedEvent.type === "context.compacted") {
      assistantBlocks.push(compactionNotice(normalizedEvent));
    } else if (normalizedEvent.type === "account.switched") {
      assistantBlocks.push(accountSwitchNotice(normalizedEvent));
    } else if (normalizedEvent.type === "message.delta") {
      if (
        lastBlock &&
        lastBlock.type === "text" &&
        lastBlock.phase === normalizedEvent.phase &&
        (lastBlock.sourceMessageId === normalizedEvent.messageId ||
          (normalizedEvent.phase === undefined &&
            (!lastBlock.sourceMessageId || !normalizedEvent.messageId)))
      ) {
        (lastBlock as { type: "text"; text: string }).text +=
          normalizedEvent.delta;
      } else {
        assistantBlocks.push({
          type: "text",
          text: normalizedEvent.delta,
          sourceMessageId: normalizedEvent.messageId,
          ...(normalizedEvent.phase ? { phase: normalizedEvent.phase } : {}),
        });
      }
      assistantText.push(normalizedEvent.delta);
    } else if (normalizedEvent.type === "message.phase") {
      for (const block of assistantBlocks)
        if (
          block.type === "text" &&
          block.sourceMessageId === normalizedEvent.messageId
        )
          block.phase = normalizedEvent.phase;
    } else if (normalizedEvent.type === "thinking.delta") {
      if (lastBlock?.type === "thinking")
        lastBlock.thinking += normalizedEvent.delta;
      else
        assistantBlocks.push({
          type: "thinking",
          thinking: normalizedEvent.delta,
          startedAt: eventTime,
        });
    } else if (normalizedEvent.type === "tool.started") {
      const existing = assistantBlocks.find(
        (block): block is ToolBlock =>
          block.type === "tool" &&
          block.toolCallId === normalizedEvent.toolCallId,
      );
      if (existing) {
        if (normalizedEvent.input)
          existing.input = { ...normalizedEvent.input, ...existing.input };
        if (existing.startedAt === undefined) {
          existing.startedAt = eventTime;
          if (existing.completedAt !== undefined)
            existing.durationMs = Math.max(0, existing.completedAt - eventTime);
        }
        return;
      }
      assistantBlocks.push({
        type: "tool",
        toolCallId: normalizedEvent.toolCallId,
        toolName: normalizedEvent.toolName,
        status: "running" as const,
        startedAt: eventTime,
        ...(normalizedEvent.input ? { input: normalizedEvent.input } : {}),
      });
    } else if (normalizedEvent.type === "tool.updated") {
      const tool = assistantBlocks.find(
        (block): block is ToolBlock =>
          block.type === "tool" &&
          block.toolCallId === normalizedEvent.toolCallId,
      );
      if (tool?.status === "running") {
        tool.toolName = normalizedEvent.toolName;
        tool.input = { ...tool.input, ...normalizedEvent.input };
      }
    } else if (normalizedEvent.type === "tool.completed") {
      const idx = assistantBlocks.findIndex(
        (b) =>
          b.type === "tool" &&
          (b as ToolBlock).toolCallId === normalizedEvent.toolCallId,
      );
      {
        const tool: ToolBlock =
          idx >= 0
            ? (assistantBlocks[idx] as ToolBlock)
            : {
                type: "tool",
                toolCallId: normalizedEvent.toolCallId,
                toolName: normalizedEvent.toolName,
                status: "completed",
                ...(normalizedEvent.input
                  ? { input: normalizedEvent.input }
                  : {}),
              };
        const completed: ToolBlock = {
          ...tool,
          status: "completed" as const,
          ...(normalizedEvent.input && Object.keys(normalizedEvent.input).length
            ? { input: { ...tool.input, ...normalizedEvent.input } }
            : {}),
          completedAt: eventTime,
          ...(normalizedEvent.durationMs !== undefined
            ? { durationMs: normalizedEvent.durationMs }
            : {}),
          ...(tool.startedAt !== undefined
            ? { durationMs: Math.max(0, eventTime - tool.startedAt) }
            : {}),
          ...(normalizedEvent.output ? { output: normalizedEvent.output } : {}),
          ...(normalizedEvent.outputSummary
            ? { outputSummary: normalizedEvent.outputSummary }
            : {}),
          ...(normalizedEvent.artifacts?.length
            ? { artifacts: normalizedEvent.artifacts }
            : {}),
        };
        if (idx >= 0) assistantBlocks[idx] = completed;
        else assistantBlocks.push(completed);
      }
    }
  }
  function finalize(
    terminalEvent: TerminalStreamEvent | undefined,
    completedAt: number,
  ) {
    // The stream has ended; missing tool results must not persist as running.
    for (const block of assistantBlocks) {
      if (
        block.type === "thinking" &&
        block.durationMs === undefined &&
        block.startedAt !== undefined
      ) {
        block.durationMs = Math.max(0, completedAt - block.startedAt);
      }
      if (block.type === "tool" && block.status === "running") {
        block.status = "completed";
        block.completedAt = completedAt;
        if (block.startedAt !== undefined)
          block.durationMs = Math.max(0, completedAt - block.startedAt);
        block.outputSummary =
          terminalEvent?.type === "run.canceled"
            ? "已停止生成。"
            : "处理失败：Agent 已结束，但未收到工具结果。";
      }
    }
    if (terminalEvent?.type === "run.canceled") {
      assistantBlocks.push({ type: "text", text: "已停止生成。" });
      assistantText.push(
        assistantText.some(Boolean) ? "\n\n已停止生成。" : "已停止生成。",
      );
    }
  }
  return { assistantText, assistantBlocks, applyEvent, finalize };
}
