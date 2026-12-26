import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ActiveProcessRegistry } from "../../../apps/server/src/agent/process-registry.js";
import { buildApp } from "../../../apps/server/src/app.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("coalesces termination and escalates to the process group during shutdown", async () => {
  vi.useFakeTimers();
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  const registry = new ActiveProcessRegistry();
  registry.register("run", 54321);
  const run = registry.terminateRun("run");
  const close = registry.terminateAll();
  await vi.advanceTimersByTimeAsync(3000);
  await Promise.all([run, close]);
  expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([
    [-54321, "SIGINT"],
    [-54321, "SIGTERM"],
    [-54321, "SIGKILL"],
  ]);
  expect(() => registry.register("late", 54322)).toThrow();
});

it("stops escalation when the process group exits", async () => {
  vi.useFakeTimers();
  const kill = vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
    if (signal === 0)
      throw Object.assign(new Error("Missing group"), { code: "ESRCH" });
    return true;
  });
  const registry = new ActiveProcessRegistry();
  registry.register("run", 54321);
  const stopped = registry.terminateRun("run");
  await vi.advanceTimersByTimeAsync(50);
  await stopped;
  expect(kill.mock.calls).toEqual([
    [-54321, "SIGINT"],
    [-54321, 0],
  ]);
});

it("terminates registered groups when Fastify closes", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-runner-close-"));
  const kill = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("Already exited"), { code: "ESRCH" });
  });
  const processRegistry = new ActiveProcessRegistry();
  processRegistry.register("run", 54321);
  try {
    const app = buildApp({
      env: { dataRoot: root, providerConnections: [] },
      processRegistry,
    });
    await app.ready();
    await app.close();
    expect(kill.mock.calls).toEqual([[-54321, "SIGINT"]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
