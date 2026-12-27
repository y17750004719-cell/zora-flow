import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ActiveProcessRegistry } from "../../../apps/server/src/agent/process-registry.js";
import { createCodexRunner } from "../../../apps/server/src/agent/runners/codex/index.js";
import { writeMockCodex } from "../agent/runners/mock-codex.js";

it("passes the current bot context on every Codex thread resume", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-codex-resume-"));
  const binary = await writeMockCodex(
    root,
    `
    if (request.method === "initialize") reply({});
    if (request.method === "thread/resume") {
      if (!request.params.developerInstructions?.includes("fresh bot memory")) process.exit(19);
      reply({ thread: { id: "thread" } });
    }
    if (request.method === "turn/start") { reply({ turn: { id: "turn" } }); notify("turn/completed", { turn: { status: "completed" } }); }
  `,
  );
  const runner = createCodexRunner(root);
  const controller = new AbortController();
  try {
    const types: string[] = [];
    for await (const event of runner.run({
      runId: "run",
      request: {
        sessionId: "session",
        conversationId: "conversation",
        prompt: "test",
      },
      config: {
        binaryPath: binary,
        enabled: true,
        permissionMode: "safe",
        defaultReasoningEffort: "default",
      },
      reasoningEffort: "default",
      signal: controller.signal,
      managedAccountHome: root,
      externalSessionId: "thread",
      canvasMcp: {
        url: "http://127.0.0.1:1/api/mcp/canvas",
        token: "fixture",
        systemPrompt: "fresh bot memory",
      },
      handoffSummary: "",
      attachments: [],
      processes: new ActiveProcessRegistry(),
      setSessionBinding: () => {},
    }))
      types.push(event.type);
    expect(types).toContain("run.completed");
  } finally {
    controller.abort();
    runner.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
