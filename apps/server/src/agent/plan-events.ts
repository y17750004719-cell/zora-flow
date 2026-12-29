import { safeToolDetail } from "./safe-tool-detail.js";

/** Normalize complete protocol snapshots into one replaceable block per turn. */
export function planEvent(
  runId: string,
  timestamp: string,
  value: unknown,
  explanation?: unknown,
) {
  if (!Array.isArray(value)) return undefined;
  const steps = value.slice(0, 100).flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const item = entry as Record<string, unknown>;
    const content = item.content ?? item.step;
    const status = item.status === "inProgress" ? "in_progress" : item.status;
    if (
      typeof content !== "string" ||
      !["pending", "in_progress", "completed"].includes(String(status))
    )
      return [];
    return [{ content: safeToolDetail(content), status }];
  });
  return {
    type: "tool.completed" as const,
    runId,
    timestamp,
    toolCallId: "turn-plan",
    toolName: "step_progress",
    output: { steps },
    ...(typeof explanation === "string" && explanation.trim()
      ? { input: { explanation: safeToolDetail(explanation) } }
      : {}),
  };
}
