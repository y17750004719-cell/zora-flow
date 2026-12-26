import { expect, it } from "vitest";
import { McpRunBridgeRegistry } from "../../../apps/server/src/mcp/mcp-run-bridge.js";

it("issues random tokens and rejects mismatches, expiration, revocation and abort", () => {
  let now = 1;
  const bridge = new McpRunBridgeRegistry(() => now);
  const controller = new AbortController();
  const context = {
    runId: "run",
    signal: controller.signal,
    tools: {
      list: [],
      call: async () => ({ content: [] }),
      dispose: async () => {},
    },
  };
  const first = bridge.registerRun(context);
  const token = bridge.registerRun(context);
  const auth = (value: string) => bridge.authenticate(`Bearer ${value}`);
  expect(Buffer.from(token, "base64url")).toHaveLength(32);
  expect(auth(first)).toBeUndefined();
  expect(auth(token)).toBe(context);
  now += 15 * 60 * 1000;
  expect(auth(token)).toBeUndefined();
  const revoked = bridge.registerRun(context);
  bridge.revoke(context.runId);
  expect(auth(revoked)).toBeUndefined();
  const aborted = bridge.registerRun(context);
  controller.abort();
  expect(auth(aborted)).toBeUndefined();
  expect(() => bridge.registerRun(context)).toThrow();
});

it("renews active credentials on authentication and explicit touch", () => {
  let now = 0;
  const bridge = new McpRunBridgeRegistry(() => now);
  const token = bridge.registerRun({
    runId: "run",
    signal: new AbortController().signal,
    tools: {
      list: [],
      call: async () => ({ content: [] }),
      dispose: async () => {},
    },
  });
  now += 14 * 60_000;
  expect(bridge.authenticate(`Bearer ${token}`)).toBeDefined();
  now += 14 * 60_000;
  bridge.touch("run");
  now += 14 * 60_000;
  expect(bridge.authenticate(`Bearer ${token}`)).toBeDefined();
  now += 15 * 60_000;
  expect(bridge.authenticate(`Bearer ${token}`)).toBeUndefined();
});
