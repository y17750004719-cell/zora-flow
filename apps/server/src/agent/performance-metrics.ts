import type { RunPerformance, TokenUsage } from "@zora/shared";
import { tokenUsageSchema } from "@zora/shared";
import {
  INTERNAL_MODEL_TAGS,
  extractUsage,
  sumReportedUsage,
} from "./token-usage.js";

type Event = {
  event: string;
  name?: string;
  run_id?: string;
  parent_ids?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  data?: Record<string, unknown>;
};
type ToolTiming = {
  name: string;
  start: number;
  end?: number;
  parallel: boolean;
  parents: string[];
  scope: string;
};

export class PerformanceMetricsCollector {
  private models = new Map<
    string,
    {
      start: number;
      first?: number;
      firstOutput?: number;
      outputChunks: number;
      kind: "main" | "subagent";
    }
  >();
  private completed = new Set<string>();
  private tools = new Map<string, ToolTiming>();
  private delegated = new Set<string>();
  private delegatedScopes = new Set<string>();
  private requests: RunPerformance["requests"] = [];
  private requestCount = 0;
  private usageSampleCount = 0;
  private usageByKind: Record<
    RunPerformance["requests"][number]["kind"],
    TokenUsage[]
  > = {
    main: [],
    subagent: [],
    summary: [],
    critic: [],
  };

  constructor(private readonly now = () => performance.now()) {}

  observe(event: Event) {
    const id = event.run_id;
    if (
      event.event === "on_custom_event" &&
      event.name === "zora.usage.recorded"
    ) {
      const requestId = event.data?.id;
      if (typeof requestId !== "string" || this.completed.has(requestId))
        return;
      this.completed.add(requestId);
      this.requestCount++;
      const kind = event.data?.kind === "critic" ? "critic" : "summary";
      const usage = tokenUsageSchema.safeParse(event.data?.usage);
      if (usage.success) {
        this.usageSampleCount++;
        this.usageByKind[kind].push(usage.data);
      }
      const duration = event.data?.durationMs;
      if (
        typeof duration === "number" &&
        Number.isFinite(duration) &&
        duration >= 0
      )
        this.addRequest({ kind, latencyMs: duration });
      return;
    }
    if (!id || event.tags?.some((tag) => INTERNAL_MODEL_TAGS.has(tag))) return;
    const parents = event.parent_ids ?? [];
    const scope = String(event.metadata?.langgraph_checkpoint_ns ?? "");
    const kind =
      parents.some((parent) => this.delegated.has(parent)) ||
      [...this.delegatedScopes].some((parent) => scope.startsWith(`${parent}|`))
        ? "subagent"
        : "main";
    if (event.event === "on_chat_model_start" && !this.models.has(id)) {
      this.models.set(id, {
        start: this.now(),
        kind,
        outputChunks: 0,
      });
    } else if (event.event === "on_chat_model_stream") {
      const model = this.models.get(id);
      if (model) {
        if (hasGeneratedContent(event.data?.chunk)) {
          model.outputChunks++;
          model.firstOutput ??= this.now();
        }
        if (model.first === undefined && hasVisibleText(event.data?.chunk))
          model.first = this.now();
      }
    } else if (event.event === "on_chat_model_error") {
      this.models.delete(id);
    } else if (event.event === "on_chat_model_end" && !this.completed.has(id)) {
      this.completed.add(id);
      this.requestCount++;
      const usage = extractUsage(event.data?.output);
      if (usage) {
        this.usageSampleCount++;
        this.usageByKind[this.models.get(id)?.kind ?? kind].push(usage);
      }
      const model = this.models.get(id);
      if (model) {
        const end = this.now();
        this.addRequest({
          kind: model.kind,
          latencyMs: Math.max(0, end - model.start),
          ...(model.first === undefined
            ? {}
            : { timeToFirstTokenMs: Math.max(0, model.first - model.start) }),
          ...(usage &&
          model.outputChunks > 1 &&
          model.firstOutput !== undefined &&
          end > model.firstOutput
            ? {
                outputTokens: usage.outputTokens,
                outputStreamMs: end - model.firstOutput,
              }
            : {}),
        });
        this.models.delete(id);
      }
    } else if (event.event === "on_tool_start" && !this.tools.has(id)) {
      if (event.name === "task" || event.name === "video_generate") {
        this.delegated.add(id);
        if (scope) this.delegatedScopes.add(scope);
      }
      const timing: ToolTiming = {
        name: event.name ?? "unknown_tool",
        start: this.now(),
        parallel: false,
        parents,
        scope,
      };
      for (const [otherId, other] of this.tools) {
        // A delegated parent and its own tools overlap through nesting, not parallel work.
        if (
          other.end === undefined &&
          !parents.includes(otherId) &&
          !other.parents.includes(id) &&
          !(other.scope && scope.startsWith(`${other.scope}|`)) &&
          !(scope && other.scope.startsWith(`${scope}|`))
        ) {
          other.parallel = true;
          timing.parallel = true;
        }
      }
      this.tools.set(id, timing);
    } else if (
      event.event === "on_tool_end" ||
      event.event === "on_tool_error"
    ) {
      const timing = this.tools.get(id);
      if (timing && timing.end === undefined) timing.end = this.now();
    }
  }

  snapshot(): RunPerformance {
    const timings = [...this.tools.values()].filter(
      (tool): tool is ToolTiming & { end: number } => tool.end !== undefined,
    );
    const names = [...new Set(timings.map((tool) => tool.name))];
    return {
      requestCount: this.requestCount,
      usageSampleCount: this.usageSampleCount,
      requests: this.requests,
      toolLatencies: Object.fromEntries(
        names.map((name) => {
          const tools = timings.filter((tool) => tool.name === name);
          const durations = tools.map((tool) =>
            Math.max(0, tool.end - tool.start),
          );
          return [
            name,
            {
              avgMs:
                durations.reduce((sum, duration) => sum + duration, 0) /
                tools.length,
              maxMs: Math.max(...durations),
              callCount: tools.length,
              parallel: tools.some((tool) => tool.parallel),
              totalWallTimeMs: intervalUnion(
                tools.map((tool) => [tool.start, tool.end]),
              ),
            },
          ];
        }),
      ),
      toolTotalMs: timings.reduce(
        (sum, tool) => sum + Math.max(0, tool.end - tool.start),
        0,
      ),
      toolWallTimeMs: intervalUnion(
        timings.map((tool) => [tool.start, tool.end]),
      ),
      usageByKind: Object.fromEntries(
        Object.entries(this.usageByKind).flatMap(([kind, samples]) => {
          const usage = sumReportedUsage(samples);
          return usage ? [[kind, usage]] : [];
        }),
      ),
    };
  }

  private addRequest(request: RunPerformance["requests"][number]) {
    this.requests.push(request);
    if (this.requests.length > 20) this.requests.shift();
  }
}

function intervalUnion(intervals: Array<[number, number]>) {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  let end = Number.NEGATIVE_INFINITY;
  let total = 0;
  for (const [start, nextEnd] of sorted) {
    total += Math.max(0, nextEnd - Math.max(start, end));
    end = Math.max(end, nextEnd);
  }
  return total;
}

function hasVisibleText(chunk: unknown) {
  if (!chunk || typeof chunk !== "object" || !("content" in chunk))
    return false;
  const content = chunk.content;
  if (typeof content === "string") return content.length > 0;
  return (
    Array.isArray(content) &&
    content.some((part) =>
      typeof part === "string"
        ? part.length > 0
        : part &&
          typeof part === "object" &&
          part.type === "text" &&
          !part.thought &&
          typeof part.text === "string" &&
          part.text.length > 0,
    )
  );
}

function hasGeneratedContent(chunk: unknown) {
  if (!chunk || typeof chunk !== "object") return false;
  const message = chunk as {
    content?: unknown;
    tool_call_chunks?: unknown[];
    additional_kwargs?: Record<string, unknown>;
  };
  if (message.tool_call_chunks?.length) return true;
  if (
    typeof message.additional_kwargs?.reasoning_content === "string" &&
    message.additional_kwargs.reasoning_content
  )
    return true;
  if (typeof message.content === "string") return message.content.length > 0;
  return (
    Array.isArray(message.content) &&
    message.content.some((part) =>
      typeof part === "string"
        ? part.length > 0
        : part &&
          typeof part === "object" &&
          [part.text, part.thinking, part.reasoning].some(
            (text) => typeof text === "string" && text.length > 0,
          ),
    )
  );
}
