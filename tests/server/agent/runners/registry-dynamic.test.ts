import { describe, expect, it, vi } from "vitest";
import type { createBuiltinRunner } from "../../../../apps/server/src/agent/runners/builtin/index.js";
import { AgentRunnerRegistry } from "../../../../apps/server/src/agent/runners/registry.js";

describe("dynamic agent runners", () => {
  it("reuses enabled runners and disposes a runner when it is disabled", async () => {
    let enabled = true;
    let revision = "installed";
    const dispose = vi.fn();
    const run = async function* () {};
    const builtin = { id: "builtin" } as ReturnType<typeof createBuiltinRunner>;
    const registry = new AgentRunnerRegistry(builtin, [], (id) =>
      enabled && id === "gemini" ? { id, run, dispose, revision } : undefined,
    );
    const first = registry.get("gemini");
    expect(first).toBeDefined();
    expect(registry.get("gemini")).toBe(first);
    expect(registry.get("unknown")).toBeUndefined();
    revision = "uninstalled";
    registry.invalidateDynamic();
    expect(registry.get("gemini")).not.toBe(first);
    await Promise.resolve();
    expect(dispose).toHaveBeenCalledOnce();
    enabled = false;
    expect(registry.get("gemini")).toBeUndefined();
    await Promise.resolve();
    expect(dispose).toHaveBeenCalledTimes(2);
    await registry.dispose();
  });
});
