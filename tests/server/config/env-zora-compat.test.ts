import { describe, expect, it } from "vitest";
import { contextConfig } from "../../../apps/server/src/config/context-config.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";

describe("Zora environment compatibility", () => {
  it("falls back to legacy names and gives ZORA names priority", () => {
    const legacy = loadServerEnv(
      {},
      { LOOMIC_DATA_ROOT: "/tmp/legacy", LOOMIC_SERVER_PORT: "3011" },
    );
    expect(legacy.dataRoot).toBe("/tmp/legacy");
    expect(legacy.port).toBe(3011);
    const primary = loadServerEnv(
      {},
      {
        LOOMIC_SERVER_PORT: "3011",
        ZORA_SERVER_PORT: "3022",
      },
    );
    expect(primary.port).toBe(3022);
  });

  it("reports current variable names for invalid configuration", () => {
    expect(() => loadServerEnv({}, { ZORA_SERVER_PORT: "0" })).toThrow(
      /ZORA_SERVER_PORT/,
    );
    expect(() =>
      loadServerEnv({}, { ZORA_AGENT_BACKEND_MODE: "invalid" }),
    ).toThrow(/ZORA_AGENT_BACKEND_MODE/);
    expect(() =>
      contextConfig({ LOOMIC_USER_CONTEXT_LIMIT: "invalid" }),
    ).toThrow(/ZORA_USER_CONTEXT_LIMIT/);
  });

  it("uses ZORA context limits while preserving legacy fallback", () => {
    expect(
      contextConfig({ LOOMIC_USER_CONTEXT_LIMIT: "30000" }).userContextLimit,
    ).toBe(30000);
    expect(
      contextConfig({
        LOOMIC_USER_CONTEXT_LIMIT: "30000",
        ZORA_USER_CONTEXT_LIMIT: "40000",
      }).userContextLimit,
    ).toBe(40000);
  });
});
