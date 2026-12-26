import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import type { ExternalAgentRunner } from "../../../apps/server/src/agent/runners/types.js";
import { createAgentRunService } from "../../../apps/server/src/agent/runtime.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { createRuntimeAgentRunnerConfigStore } from "../../../apps/server/src/config/runtime-agent-runner-config.js";
import { registerCanvasMcpServer } from "../../../apps/server/src/mcp/canvas-mcp-server.js";
import { McpRunBridgeRegistry } from "../../../apps/server/src/mcp/mcp-run-bridge.js";

it("gates transport and dispatches MCP requests", async () => {
  let now = 0;
  const bridge = new McpRunBridgeRegistry(() => now);
  const app = Fastify();
  registerCanvasMcpServer(app, bridge);
  const list = [
    { name: "test", description: "Test", inputSchema: { type: "object" } },
  ];
  const token = bridge.registerRun({
    runId: "run",
    signal: new AbortController().signal,
    tools: {
      list,
      call: async () => ({ content: [{ type: "text", text: "called" }] }),
      dispose: async () => {},
    },
  });
  const url = "/api/mcp/canvas";
  const headers = { authorization: `Bearer ${token}` };
  const rpc = (method: string, params?: object, id?: number) =>
    app.inject({
      method: "POST",
      url,
      headers,
      payload: { jsonrpc: "2.0", method, params, id },
    });
  try {
    expect(
      (await app.inject({ method: "POST", url, headers })).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers,
          remoteAddress: "192.0.2.1",
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers: { ...headers, origin: "http://localhost" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers: { authorization: "Bearer invalid" },
        })
      ).statusCode,
    ).toBe(401);
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(
      405,
    );
    expect(
      (await app.inject({ method: "DELETE", url, headers })).statusCode,
    ).toBe(204);
    expect(
      (await rpc("initialize", { protocolVersion: "2025-03-26" }, 1)).json(),
    ).toMatchObject({ id: 1, result: { protocolVersion: "2025-03-26" } });
    expect((await rpc("notifications/initialized")).statusCode).toBe(202);
    expect((await rpc("ping", {}, 2)).json()).toMatchObject({
      id: 2,
      result: {},
    });
    expect((await rpc("tools/list", {}, 3)).json()).toMatchObject({
      result: { tools: list },
    });
    expect((await rpc("tools/call", { name: "test" }, 4)).json()).toMatchObject(
      { result: { content: [{ text: "called" }] } },
    );
    expect(
      (await rpc("tools/call", { name: "unknown" }, 5)).json(),
    ).toMatchObject({ error: { code: -32602 } });
    now += 15 * 60 * 1000;
    expect((await rpc("ping", {}, 6)).statusCode).toBe(401);
  } finally {
    await app.close();
  }
});

it("merges MCP and driver events and revokes the runtime token", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-mcp-runtime-"));
  const bridge = new McpRunBridgeRegistry();
  const runnerConfigStore = createRuntimeAgentRunnerConfigStore(root);
  await runnerConfigStore.updateRunnerConfig("codex", { enabled: true });
  const timestamp = "2026-12-22T00:00:00.000Z";
  let header: string | undefined;
  const runner: ExternalAgentRunner = {
    id: "codex",
    displayName: "Codex",
    description: "",
    validateConfig: vi.fn(),
    probe: vi.fn(),
    readRateLimits: vi.fn(),
    testConnection: vi.fn(),
    dispose: vi.fn(),
    async *run(context) {
      header = `Bearer ${context.canvasMcp?.token}`;
      const active = bridge.authenticate(header);
      expect(active?.tools.list.map(({ name }) => name)).toContain(
        "link_preview",
      );
      expect(active?.tools.list.map(({ name }) => name)).not.toContain(
        "image_search",
      );
      yield {
        type: "run.started",
        runId: context.runId,
        timestamp,
        sessionId: "session-1",
        conversationId: "conversation-1",
      };
      expect(await active?.tools.call("list_skills", {})).toMatchObject({
        content: [{ type: "text", text: '{"skills":[]}' }],
      });
      yield { type: "run.completed", runId: context.runId, timestamp };
    },
  };
  const service = createAgentRunService({
    env: loadServerEnv(
      { dataRoot: root, providerConnections: [], agentBackendMode: "state" },
      {},
    ),
    externalRunners: [runner],
    runnerConfigStore,
    mcpRunBridge: bridge,
  });
  try {
    const accepted = service.createRun({
      agentEngine: "codex",
      prompt: "Create a poster",
      sessionId: "session-1",
      conversationId: "conversation-1",
    });
    const events = [];
    for await (const event of service.streamRun(accepted.runId))
      events.push(event.type);
    expect(events).toEqual([
      "run.started",
      "tool.started",
      "tool.completed",
      "run.completed",
    ]);
    expect(header).toMatch(/^Bearer /);
    expect(bridge.authenticate(header)).toBeUndefined();
  } finally {
    service.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("streams keepalives and progress while a tool remains pending", async () => {
  const bridge = new McpRunBridgeRegistry();
  const app = Fastify();
  registerCanvasMcpServer(app, bridge);
  let finish!: (value: { content: { type: "text"; text: string }[] }) => void;
  const result = new Promise<{ content: { type: "text"; text: string }[] }>(
    (resolve) => {
      finish = resolve;
    },
  );
  const token = bridge.registerRun({
    runId: "run",
    signal: new AbortController().signal,
    tools: {
      list: [{ name: "ask_user", description: "Ask", inputSchema: {} }],
      call: async () => result,
      dispose: async () => {},
    },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  try {
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/mcp/canvas`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "ask_user",
            arguments: {},
            _meta: { progressToken: "p" },
          },
        }),
      },
    );
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body?.getReader();
    if (!reader) throw new Error("No stream");
    const decoder = new TextDecoder();
    let text = decoder.decode((await reader.read()).value);
    const progress = await reader.read();
    text += decoder.decode(progress.value);
    expect(text).toContain(": keep-alive");
    if (!text.includes("notifications/progress"))
      text += decoder.decode((await reader.read()).value);
    expect(text).toContain("notifications/progress");
    finish({ content: [{ type: "text", text: "done" }] });
    while (!text.includes('"id":1')) {
      const part = await reader.read();
      if (part.done) break;
      text += decoder.decode(part.value);
    }
    expect(text).toContain('"id":1');
  } finally {
    finish({ content: [] });
    await app.close();
  }
}, 25_000);
