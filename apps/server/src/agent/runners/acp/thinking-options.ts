import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import {
  type ChatModelThinkingCapability,
  SAFE_THINKING_EFFORT_PATTERN,
  type ThinkingEffort,
} from "@zora/shared";

function normalizeLevel(value: string) {
  if (!SAFE_THINKING_EFFORT_PATTERN.test(value)) return;
  switch (value.toLowerCase()) {
    case "extra_high":
    case "extra-high":
    case "extrahigh":
      return "xhigh";
    case "med":
      return "medium";
    case "min":
      return "minimal";
    default:
      return value.toLowerCase();
  }
}

export function getAcpThinkingOptions(options: SessionConfigOption[] = []) {
  const option = options.find((entry) => entry.category === "thought_level");
  if (option?.type !== "select") return;
  const values = new Map<ThinkingEffort, string>();
  const entries = option.options.flatMap((entry) =>
    "options" in entry ? entry.options : [entry],
  );
  const current = entries.find(({ value }) => value === option.currentValue);
  const defaultEffort = current && normalizeLevel(current.value);
  for (const entry of entries) {
    const effort = normalizeLevel(entry.value);
    if (effort && (entry === current || !values.has(effort)))
      values.set(effort, entry.value);
  }
  if (!values.size) return;
  const capability: ChatModelThinkingCapability = {
    supported: true,
    mode: "levels",
    efforts: [...new Set(["default", ...values.keys()])],
    defaultEffort: defaultEffort ?? "default",
  };
  return { option, values, capability };
}
