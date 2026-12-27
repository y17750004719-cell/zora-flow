import { describe, expect, it } from "vitest";
import {
  imageGenerationPreferenceSchema,
  parseStoredImagePreference,
  supportsAgentNativeImageGeneration,
  videoGenerationPreferenceSchema,
} from "../../packages/shared/src/index.js";

describe("native image preference", () => {
  it("accepts the new mode while preserving existing preferences", () => {
    for (const mode of ["auto", "manual", "agent-native"] as const) {
      const preference = { mode, models: ["first", "second"] };
      expect(imageGenerationPreferenceSchema.parse(preference)).toEqual({
        mode,
        models: ["first"],
      });
      expect(parseStoredImagePreference(JSON.stringify(preference))?.mode).toBe(
        mode,
      );
    }
    expect(
      videoGenerationPreferenceSchema.safeParse({
        mode: "agent-native",
        models: [],
      }).success,
    ).toBe(false);
    expect(supportsAgentNativeImageGeneration("codex")).toBe(true);
    expect(supportsAgentNativeImageGeneration("antigravity-acp")).toBe(true);
  });
});
