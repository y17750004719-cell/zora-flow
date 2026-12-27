import { describe, expect, it } from "vitest";
import {
  BOT_BUDGET,
  BOT_CANVAS_ID_REGEX,
  BOT_DEFAULT_GLOBAL_MEMORY_SEEDS,
  BOT_MEMORY_CATEGORIES,
  BOT_MEMORY_ID_REGEX,
  BOT_PERSONA_PRESETS,
  BOT_TOPIC_SLUG_REGEX,
  botMemoryItemSchema,
  botProfileSchema,
} from "../../packages/shared/src/bot-profile.js";

describe("bot profile contracts", () => {
  it("validates identifiers and rejects traversal", () => {
    expect(BOT_TOPIC_SLUG_REGEX.test("brand-palette")).toBe(true);
    expect(BOT_TOPIC_SLUG_REGEX.test("../secret")).toBe(false);
    expect(BOT_CANVAS_ID_REGEX.test("../secret")).toBe(false);
    expect(BOT_MEMORY_ID_REGEX.test("mem_12345678")).toBe(true);
  });

  it("validates memory and provides profile defaults", () => {
    expect(
      botMemoryItemSchema.safeParse({
        id: "mem_12345678",
        scope: "global",
        date: null,
        category: "fact",
        source: "manual",
        content: "Preference",
      }).success,
    ).toBe(true);
    expect(botProfileSchema.parse({ updatedAt: "now" }).name).toBe("Zora");
  });

  it("provides four bounded presets", () => {
    expect(BOT_PERSONA_PRESETS).toHaveLength(4);
    for (const preset of BOT_PERSONA_PRESETS) {
      expect(preset.content.trim().length).toBeGreaterThan(0);
      expect(preset.content).toMatch(/^#\s+\S/m);
      expect(Buffer.byteLength(preset.content)).toBeLessThanOrEqual(
        BOT_BUDGET.SOUL_MAX_BYTES,
      );
    }
  });

  it("provides seven valid global memory seeds", () => {
    expect(BOT_DEFAULT_GLOBAL_MEMORY_SEEDS).toHaveLength(7);
    for (const seed of BOT_DEFAULT_GLOBAL_MEMORY_SEEDS) {
      expect(BOT_MEMORY_CATEGORIES).toContain(seed.category);
      expect(seed.content.trim().length).toBeGreaterThan(0);
      expect(seed.content.length).toBeLessThanOrEqual(
        BOT_BUDGET.MEMORY_ITEM_MAX_CHARS,
      );
    }
  });
});

it("allows only named bot tools while retaining the raw write and execution bans", async () => {
  const { TOOL_PERMISSIONS, isToolProhibited } = await import(
    "../../packages/shared/src/tool-permissions.js"
  );
  for (const name of [
    "remember_fact",
    "forget_fact",
    "read_memory_topic",
    "update_soul",
  ]) {
    expect(TOOL_PERMISSIONS[name]).toBeDefined();
    expect(isToolProhibited(name)).toBe(false);
  }
  for (const name of ["write_file", "edit_file", "execute", "bash", "shell"])
    expect(isToolProhibited(name)).toBe(true);
});

it("accepts structured bot error codes in shared HTTP responses", async () => {
  const { applicationErrorResponseSchema } = await import(
    "../../packages/shared/src/http.js"
  );
  for (const code of [
    "secret_detected",
    "memory_changed_since_preview",
    "tidy_up_invalid_output",
    "model_unavailable",
    "invalid_avatar_type",
  ])
    expect(
      applicationErrorResponseSchema.safeParse({
        error: { code, message: "failure" },
      }).success,
    ).toBe(true);
});
