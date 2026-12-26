// Adapted from stablyai/orca (NativeChatEffortControl.tsx and native-chat-effort-levels.ts @ 778b35d9), MIT License, Copyright (c) 2026 Lovecast Inc.
import type { ChatModelThinkingCapability, ThinkingEffort } from "@zora/shared";

const KNOWN_EFFORT_LABELS: Readonly<Record<string, string>> = {
  default: "默认",
  off: "关",
  on: "开",
  none: "关",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "极高",
  ultra: "极限",
  persistent: "持久",
};

export const settingsEfforts = [
  "default",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
] as const;

export function formatEffortLabel(effort: ThinkingEffort) {
  const key = effort.toLowerCase();
  const label = Object.hasOwn(KNOWN_EFFORT_LABELS, key)
    ? KNOWN_EFFORT_LABELS[key]
    : undefined;
  return label ?? effort.charAt(0).toUpperCase() + effort.slice(1);
}

const levelOrder: readonly ThinkingEffort[] = [
  "none",
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
];

export function buildEffortStops(capability?: ChatModelThinkingCapability) {
  if (!capability?.supported || capability.mode === "none") return [];
  const order =
    capability.mode === "toggle"
      ? ["off", "on"]
      : [
          ...levelOrder,
          ...capability.efforts.filter(
            (value) => value !== "default" && !levelOrder.includes(value),
          ),
        ];
  return [...new Set(order)]
    .filter((value) => capability.efforts.includes(value))
    .map((value) => ({ value, label: formatEffortLabel(value) }));
}

export function formatTriggerEffortLabel(
  effort: ThinkingEffort,
  capability?: ChatModelThinkingCapability,
) {
  return buildEffortStops(capability).length &&
    (effort === "default" || capability?.efforts.includes(effort))
    ? formatEffortLabel(effort)
    : "";
}
