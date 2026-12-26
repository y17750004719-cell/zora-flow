import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { ActiveProcessRegistry } from "../../../../apps/server/src/agent/process-registry.js";
import { connectAcp } from "../../../../apps/server/src/agent/runners/acp/client.js";

it("uses SDK stdio transport and sends cancel before process cleanup", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-acp-client-"));
  const processes = new ActiveProcessRegistry();
  const updates: unknown[] = [];
  const client = connectAcp({
    command: process.execPath,
    args: [resolve("../../tests/server/agent/runners/mock-acp-agent.mjs")],
    cwd: process.cwd(),
    env: { MOCK_ACP_LOG: join(dir, "log") },
    runId: "mock-run",
    processes,
    onUpdate: (update) => updates.push(update),
  });
  try {
    await client.ready;
    const initial = await client.agent.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    expect(initial.agentCapabilities?.loadSession).toBe(true);
    const session = await client.agent.request("session/new", {
      cwd: dir,
      mcpServers: [],
    });
    expect(session.sessionId).toBe("mock-session");
    const prompt = client.agent
      .request("session/prompt", {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "hi" }],
      })
      .catch(() => undefined);
    await new Promise<void>((resolveUpdate) => {
      const check = () =>
        updates.length ? resolveUpdate() : setTimeout(check, 5);
      check();
    });
    await client.cancel(session.sessionId);
    await prompt;
    expect(await readFile(join(dir, "log"), "utf8")).toBe("cancel\n");
    expect(updates).toMatchObject([{ sessionUpdate: "agent_message_chunk" }]);
  } finally {
    await client.close();
    await processes.terminateAll();
    await rm(dir, { recursive: true, force: true });
  }
});
