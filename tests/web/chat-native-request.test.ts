import { buildRunStreamRequest } from "@/lib/chat-send-helpers";
import { expect, it } from "vitest";

it("sends native preference only to the supported engine without changing it", () => {
  const preference = { mode: "agent-native" as const, models: [] };
  const args = {
    currentSessionId: "s",
    canvasId: "c",
    promptText: "cat",
    accessToken: "token",
    currentAttachments: [],
    currentMentions: [],
    currentImageGenerationPreference: preference,
    requestedModel: undefined,
    effort: "default" as const,
  };
  expect(
    buildRunStreamRequest({
      ...args,
      runner: { engine: "codex", model: undefined, effort: "default" },
    }).imageGenerationPreference,
  ).toEqual(preference);
  expect(
    buildRunStreamRequest({
      ...args,
      runner: {
        engine: "antigravity-acp",
        model: undefined,
        effort: "default",
      },
    }).imageGenerationPreference,
  ).toEqual(preference);
  expect(
    buildRunStreamRequest({
      ...args,
      runner: { engine: "builtin", model: undefined, effort: "default" },
    }).imageGenerationPreference,
  ).toBeUndefined();
  expect(preference.mode).toBe("agent-native");
});

it("sends the resolved project model for unsupported engines", () => {
  const selected = { mode: "manual" as const, models: ["project/image-a"] };
  expect(
    buildRunStreamRequest({
      currentSessionId: "s",
      canvasId: "c",
      promptText: "cat",
      accessToken: "token",
      currentAttachments: [],
      currentMentions: [],
      currentImageGenerationPreference: selected,
      requestedModel: undefined,
      effort: "default",
      runner: { engine: "builtin", model: undefined, effort: "default" },
    }).imageGenerationPreference,
  ).toEqual(selected);
});
