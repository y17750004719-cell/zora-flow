// Adapted from stablyai/orca (MIT), codex structured timeline, commit 8fd66e8.
// Copyright (c) 2026 Lovecast Inc.
import {
  type TokenUsage,
  type ZoraError,
  redactMediaDetailText,
  streamEventSchema,
  tokenUsageSchema,
} from "@zora/shared";
import {
  type CodexRateLimits,
  formatCodexRateLimitError,
} from "./rate-limits.js";

const tools: Record<string, string> = {
  commandExecution: "bash",
  fileChange: "edit_file",
  imageView: "view_images",
  webSearch: "web_search",
  mcpToolCall: "mcp_tool",
  plan: "plan",
};

type CodexFailure = { codexErrorInfo?: unknown; message?: unknown };

function classifyFailure(
  error: CodexFailure | undefined,
  rateLimits: CodexRateLimits,
): ZoraError {
  const info = error?.codexErrorInfo;
  const limited = formatCodexRateLimitError(info, rateLimits.snapshot);
  if (limited) return { code: "agent_runner_rate_limited", message: limited };
  if (info === "serverOverloaded")
    return {
      code: "agent_runner_overloaded",
      message: "Codex 服务繁忙，请稍后再试。",
    };
  const text = typeof error?.message === "string" ? error.message : "";
  if (
    info === "unauthorized" ||
    /(?:unauthenticated|not logged in|authentication required)/i.test(text)
  )
    return {
      code: "run_failed",
      message: "Codex 未登录或登录已失效，请运行 codex login 后重试。",
    };
  if (
    info === "modelNotFound" ||
    /(?:model.{0,100}(?:not found|unavailable|not supported))/i.test(text)
  )
    return {
      code: "run_failed",
      message: "所选 Codex 模型不可用，请刷新模型列表后重新选择。",
    };
  return { code: "run_failed", message: "Codex 对话失败，请重试。" };
}

function safeToolDetail(value: string) {
  return redactMediaDetailText(
    value.replace(
      /(--(?:api[-_]?key|(?:access[-_]?)?token|secret|password|authorization)\s+)(?:"[^"]*"|'[^']*'|\S+)/gi,
      "$1[已隐藏]",
    ),
  )
    .replace(/(?:\/(?:Users|home|private|tmp|var)\/)[^\s"'<>]+/g, "[已隐藏]")
    .slice(0, 500);
}

export function createCodexEventMapper(
  runId: string,
  rateLimits: CodexRateLimits,
  consumeMcpToolStart?: (name: string) => boolean,
  includeWorkspaceDetails = false,
  canvasServerName = "zora_canvas",
) {
  let usage: TokenUsage | undefined;
  const plans = new Map<string, string>();
  return (method: string, params: unknown) => {
    const p = params as {
      delta?: string;
      itemId?: string;
      plan?: unknown;
      item?: {
        id: string;
        type: string;
        server?: string;
        tool?: string;
        error?: unknown;
        status?: string;
        command?: unknown;
        exitCode?: unknown;
        changes?: unknown;
        path?: unknown;
        query?: unknown;
        text?: unknown;
        aggregatedOutput?: unknown;
      };
      tokenUsage?: {
        last: unknown;
        total: unknown;
        modelContextWindow?: number;
      };
      ordinaryUsageAllowed?: boolean;
      rateLimits?: Parameters<CodexRateLimits["update"]>[0];
      turn?: { status: string; error?: CodexFailure };
      error?: CodexFailure;
      willRetry?: boolean;
    } | null;
    const base = { runId, timestamp: new Date().toISOString() };
    let event: object | undefined;
    switch (method) {
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
      case "item/agentMessage/delta":
        event = {
          ...base,
          type:
            method === "item/agentMessage/delta"
              ? "message.delta"
              : "thinking.delta",
          delta: p?.delta,
          messageId: p?.itemId,
        };
        break;
      case "thread/compacted":
        event = { ...base, type: "context.compacted" };
        break;
      case "item/plan/delta": {
        const id = p?.itemId ?? "plan";
        const text = safeToolDetail((plans.get(id) ?? "") + (p?.delta ?? ""));
        plans.set(id, text);
        event = {
          ...base,
          type: "tool.completed",
          toolCallId: id,
          toolName: "plan",
          outputSummary: text,
        };
        break;
      }
      case "turn/plan/updated":
        event = {
          ...base,
          type: "tool.completed",
          toolCallId: "turn-plan",
          toolName: "plan",
          outputSummary: Array.isArray(p?.plan)
            ? p.plan
                .slice(0, 20)
                .map((step) =>
                  typeof step?.step === "string"
                    ? safeToolDetail(step.step)
                    : "",
                )
                .filter(Boolean)
                .join("；") || "计划已更新"
            : "计划已更新",
        };
        break;
      case "item/started":
      case "item/completed": {
        const item = p?.item;
        if (!item) break;
        if (item.type === "contextCompaction") {
          if (method === "item/completed")
            event = { ...base, type: "context.compacted" };
          break;
        }
        if (
          item.type === "mcpToolCall" &&
          item.server === canvasServerName &&
          (method === "item/started" || !item.tool)
        )
          break;
        if (
          item.type === "mcpToolCall" &&
          item.server === canvasServerName &&
          item.tool &&
          method === "item/completed"
        ) {
          const delivered = consumeMcpToolStart?.(item.tool);
          if (!delivered && (item.status === "failed" || item.error))
            event = {
              ...base,
              type: "tool.completed",
              toolCallId: item.id,
              toolName: item.tool,
              outputSummary: "Codex 无法调用画布工具。",
            };
          break;
        }
        const toolName = Object.hasOwn(tools, item.type)
          ? tools[item.type]
          : undefined;
        if (!toolName) break;
        const details: Record<string, unknown> = {};
        if (item.type === "imageView" && typeof item.path === "string")
          details.path = item.path.split(/[\\/]/).pop();
        if (item.type === "webSearch" && typeof item.query === "string")
          details.query = safeToolDetail(item.query);
        if (item.type === "mcpToolCall") {
          details.server = safeToolDetail(item.server ?? "");
          details.tool = safeToolDetail(item.tool ?? "");
        }
        if (item.type === "plan" && typeof item.text === "string")
          details.text = safeToolDetail(item.text);
        if (includeWorkspaceDetails && item.type === "commandExecution") {
          if (typeof item.command === "string")
            details.command = safeToolDetail(item.command);
          if (Number.isInteger(item.exitCode)) details.exitCode = item.exitCode;
          if (typeof item.aggregatedOutput === "string")
            details.outputLength = item.aggregatedOutput.length;
        }
        if (
          includeWorkspaceDetails &&
          item.type === "fileChange" &&
          Array.isArray(item.changes)
        ) {
          details.files = item.changes
            .slice(0, 20)
            .flatMap((change) =>
              change && typeof change.path === "string"
                ? [safeToolDetail(change.path)]
                : [],
            );
        }
        event = {
          ...base,
          type: method === "item/started" ? "tool.started" : "tool.completed",
          toolCallId: item.id,
          toolName,
          ...(Object.keys(details).length
            ? { [method === "item/started" ? "input" : "output"]: details }
            : {}),
        };
        break;
      }
      case "account/rateLimits/updated":
        if (p?.rateLimits)
          rateLimits.update({
            ...p.rateLimits,
            ordinaryUsageAllowed:
              p.ordinaryUsageAllowed ??
              p.rateLimits.ordinaryUsageAllowed ??
              null,
          });
        break;
      case "thread/tokenUsage/updated": {
        const last = tokenUsageSchema.safeParse(p?.tokenUsage?.last);
        const total = tokenUsageSchema.safeParse(p?.tokenUsage?.total);
        if (!last.success || !total.success) break;
        usage = total.data;
        const capacity = p?.tokenUsage?.modelContextWindow ?? undefined;
        event = {
          ...base,
          type: "context.updated",
          status: {
            route: "codex",
            tokens: last.data.totalTokens,
            capacity,
            inputBudget: capacity ?? Math.max(last.data.totalTokens, 1),
            outputReserve: 0,
            capacitySource: capacity ? "sdk" : "unknown",
            source: "provider-based",
            lastProviderUsage: last.data,
            cumulativeUsage: usage,
            updatedAt: base.timestamp,
          },
        };
        break;
      }
      case "error":
        if (p?.willRetry === false)
          event = {
            ...base,
            type: "run.failed",
            usage,
            error: classifyFailure(p.error, rateLimits),
          };
        break;
      case "turn/completed": {
        if (p?.turn?.status === "completed")
          event = { ...base, type: "run.completed", usage };
        if (p?.turn?.status === "interrupted")
          event = { ...base, type: "run.canceled", usage };
        if (p?.turn?.status === "failed")
          event = {
            ...base,
            type: "run.failed",
            usage,
            error: classifyFailure(p.turn.error, rateLimits),
          };
        break;
      }
    }
    const result = streamEventSchema.safeParse(event);
    return result.success ? result.data : undefined;
  };
}
