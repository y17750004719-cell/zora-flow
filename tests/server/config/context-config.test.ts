import { describe, expect, it } from "vitest";
import { contextConfig } from "../../../apps/server/src/config/context-config.js";

describe("context configuration", () => {
  it("rejects invalid compaction environment values", () => {
    expect(contextConfig({})).toMatchObject({
      userContextLimit: 256000,
      compactThreshold: 0.8,
      unknownCapacityLimit: undefined,
      retainedMessageBudget: 64000,
    });
    expect(() => contextConfig({ LOOMIC_FALLBACK_BUFFER: "256000" })).toThrow();
  });

  it.each(["0", "-0.1", "1.1", "NaN", "Infinity", "nonsense"])(
    "rejects invalid threshold %s",
    (value) => {
      expect(() => contextConfig({ LOOMIC_COMPACT_THRESHOLD: value })).toThrow(
        /ZORA_COMPACT_THRESHOLD/,
      );
    },
  );

  it.each(["0", "-1", "1.5", "Infinity", "9007199254740992"])(
    "rejects invalid user window %s",
    (value) => {
      expect(() => contextConfig({ LOOMIC_USER_CONTEXT_LIMIT: value })).toThrow(
        /ZORA_USER_CONTEXT_LIMIT/,
      );
    },
  );

  it("accepts explicit local windows and fractional thresholds without activating a blank unknown-route ceiling", () => {
    expect(
      contextConfig({
        LOOMIC_USER_CONTEXT_LIMIT: "128000",
        LOOMIC_COMPACT_THRESHOLD: "0.625",
        LOOMIC_UNKNOWN_CONTEXT_LIMIT: "",
      }),
    ).toMatchObject({
      userContextLimit: 128000,
      compactThreshold: 0.625,
      unknownCapacityLimit: undefined,
    });
    expect(
      contextConfig({ LOOMIC_COMPACT_THRESHOLD: "1" }).compactThreshold,
    ).toBe(1);
  });
});
