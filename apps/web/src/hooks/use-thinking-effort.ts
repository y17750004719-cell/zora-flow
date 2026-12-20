"use client";

import {
  type ChatModelThinkingCapability,
  type ModelInfo,
  type ThinkingEffort,
  thinkingEffortSchema,
} from "@zora/shared";
import { useSyncExternalStore } from "react";
import {
  legacyStorageKey,
  readMigratedStorageItem,
  writeMigratedStorageItem,
} from "../lib/legacy-storage";

const key = "zora:agent-thinking-effort";
const legacyKey = legacyStorageKey(key);
const initialEffort = "medium";
const listeners = new Set<() => void>();
let selection: ThinkingEffort = initialEffort;
let writeFailed = false;

function read(): ThinkingEffort {
  if (writeFailed) return selection;
  try {
    const parsed = thinkingEffortSchema.safeParse(
      readMigratedStorageItem(key, legacyKey),
    );
    return parsed.success ? parsed.data : initialEffort;
  } catch {
    return selection;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  function onStorage(event: StorageEvent) {
    if (event.key === key || event.key === null) listener();
  }
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function setThinkingEffort(value: ThinkingEffort) {
  selection = value;
  try {
    writeFailed = !writeMigratedStorageItem(key, legacyKey, value);
  } catch {
    writeFailed = true;
  }
  for (const listener of listeners) listener();
}

export function useThinkingEffort() {
  return [
    useSyncExternalStore<ThinkingEffort>(subscribe, read, () => initialEffort),
    setThinkingEffort,
  ] as const;
}

export function selectableThinkingEfforts(
  capability?: ChatModelThinkingCapability,
): ThinkingEffort[] {
  if (!capability?.supported) return [];
  if (capability.mode === "toggle")
    return capability.efforts.filter((effort) => effort !== "default");
  if (capability.mode === "levels")
    return capability.efforts.filter(
      (effort) =>
        effort === "low" ||
        effort === "medium" ||
        effort === "high" ||
        effort === "xhigh",
    );
  return [];
}

export function effectiveThinkingEffort(
  selected: ThinkingEffort,
  model?: Pick<ModelInfo, "thinking">,
): ThinkingEffort {
  const visible = selectableThinkingEfforts(model?.thinking);
  if (visible.includes(selected)) return selected;
  if (visible.includes(initialEffort)) return initialEffort;
  if (visible.includes("on")) return "on";
  return visible[0] ?? "default";
}
