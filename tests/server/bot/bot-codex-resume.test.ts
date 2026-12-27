import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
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

it("restarts with the changed native image policy while resuming the same thread", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-codex-policy-"));
  const log = join(root, "launches.jsonl");
  const binary = await writeMockCodex(
    root,
    `
    if (request.method === "initialize") { require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }) + "\\n"); reply({}); }
    if (request.method === "thread/resume") { if (request.params.threadId !== "thread") process.exit(20); reply({ thread: { id: "thread" } }); }
    if (request.method === "turn/start") { reply({ turn: { id: "turn" } }); notify("turn/completed", { turn: { status: "completed" } }); }
  `,
  );
  const runner = createCodexRunner(root);
  try {
    for (const mode of ["agent-native", "manual"] as const) {
      const bindings: string[] = [];
      for await (const _event of runner.run({
        runId: `run-${mode}`,
        request: {
          sessionId: "session",
          conversationId: "conversation",
          prompt: "test",
          imageGenerationPreference: {
            mode,
            models: mode === "manual" ? ["other"] : [],
          },
        },
        config: {
          binaryPath: binary,
          enabled: true,
          permissionMode: "safe",
          defaultReasoningEffort: "default",
        },
        reasoningEffort: "default",
        signal: new AbortController().signal,
        managedAccountHome: root,
        externalSessionId: "thread",
        handoffSummary: "",
        attachments: [],
        processes: new ActiveProcessRegistry(),
        setSessionBinding: (binding) =>
          bindings.push(binding.externalSessionId),
      })) {
        /* consume */
      }
      expect(bindings).toContain("thread");
    }
    const launches = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { pid: number; args: string[] });
    expect(launches).toHaveLength(2);
    expect(launches[0]?.pid).not.toBe(launches[1]?.pid);
    expect(launches[0]?.args).not.toContain("image_generation");
    expect(launches[1]?.args).toContain("image_generation");
  } finally {
    runner.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("waits for native image ingestion before completing the Codex turn", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-codex-image-"));
  const png = await sharp({
    create: { width: 2, height: 3, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  const binary = await writeMockCodex(
    root,
    `
    if (request.method === "initialize") reply({});
    if (request.method === "thread/resume") reply({ thread: { id: "thread" } });
    if (request.method === "turn/start") { reply({ turn: { id: "turn" } }); notify("item/started", { item: { type: "imageGeneration", id: "image" } }); notify("item/completed", { item: { type: "imageGeneration", id: "image", result: ${JSON.stringify(png.toString("base64"))} } }); notify("turn/completed", { turn: { status: "completed" } }); }
  `,
  );
  const runner = createCodexRunner(root);
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ingestStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const events: string[] = [];
  try {
    const task = (async () => {
      for await (const event of runner.run({
        runId: "run-image",
        request: {
          sessionId: "session",
          conversationId: "conversation",
          prompt: "test",
          imageGenerationPreference: { mode: "agent-native", models: [] },
        },
        config: {
          binaryPath: binary,
          enabled: true,
          permissionMode: "safe",
          defaultReasoningEffort: "default",
        },
        reasoningEffort: "default",
        signal: new AbortController().signal,
        managedAccountHome: root,
        externalSessionId: "thread",
        handoffSummary: "",
        attachments: [],
        processes: new ActiveProcessRegistry(),
        setSessionBinding: () => {},
        canvasMcp: {
          url: "http://127.0.0.1:1",
          token: "token",
          systemPrompt: "test",
          ingestNativeImage: async () => {
            started();
            await gate;
            return {
              imageUrl: "http://localhost/image",
              assetId: "asset",
              canvasNodeId: "node",
              width: 2,
              height: 3,
              mimeType: "image/png",
            };
          },
        },
      }))
        events.push(event.type);
    })();
    await ingestStarted;
    expect(events).not.toContain("run.completed");
    release();
    await task;
    expect(events).toEqual([
      "run.started",
      "tool.started",
      "tool.completed",
      "canvas.sync",
      "run.completed",
    ]);
  } finally {
    release();
    runner.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("closes an active native image item when the turn is canceled", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-codex-cancel-"));
  const binary = await writeMockCodex(
    root,
    `
    if (request.method === "initialize") reply({});
    if (request.method === "thread/resume") reply({ thread: { id: "thread" } });
    if (request.method === "turn/start") { reply({ turn: { id: "turn" } }); notify("item/started", { item: { type: "imageGeneration", id: "image" } }); }
    if (request.method === "turn/interrupt") reply({});
  `,
  );
  const runner = createCodexRunner(root);
  const controller = new AbortController();
  const events: import("@zora/shared").StreamEvent[] = [];
  try {
    try {
      for await (const event of runner.run({
        runId: "run-cancel",
        request: {
          sessionId: "session",
          conversationId: "conversation",
          prompt: "test",
          imageGenerationPreference: { mode: "agent-native", models: [] },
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
        handoffSummary: "",
        attachments: [],
        processes: new ActiveProcessRegistry(),
        setSessionBinding: () => {},
      })) {
        events.push(event);
        if (event.type === "tool.started") controller.abort();
      }
    } catch {
      expect(controller.signal.aborted).toBe(true);
    }
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.completed",
        toolName: "generate_image",
        output: { error: "图片生成已取消。" },
      }),
    );
  } finally {
    controller.abort();
    runner.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
