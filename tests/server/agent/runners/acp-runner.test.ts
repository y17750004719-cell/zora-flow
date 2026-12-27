import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { codexRunnerConfigSchema } from "@zora/shared";
import type { StreamEvent } from "@zora/shared";
import { expect, it } from "vitest";
import { ActiveProcessRegistry } from "../../../../apps/server/src/agent/process-registry.js";
import { createAcpAuthService } from "../../../../apps/server/src/agent/runners/acp/auth.js";
import { createAcpRun } from "../../../../apps/server/src/agent/runners/acp/index.js";

it("runs and resumes a mock ACP session with streamed output", async () => {
  const processes = new ActiveProcessRegistry();
  const runner = createAcpRun("gemini", async () => ({
    command: process.execPath,
    args: [resolve("../../tests/server/agent/runners/mock-acp-agent.mjs")],
  }));
  const bindings: string[] = [];
  const run = (externalSessionId?: string) =>
    runner({
      runId: externalSessionId ? "run-2" : "run-1",
      request: { sessionId: "s", conversationId: "c", prompt: "finish" },
      config: codexRunnerConfigSchema.parse({}),
      reasoningEffort: "default",
      signal: new AbortController().signal,
      handoffSummary: "prior context",
      attachments: [],
      processes,
      setSessionBinding: (binding) => bindings.push(binding.externalSessionId),
      ...(externalSessionId ? { externalSessionId } : {}),
    });
  try {
    for (const sessionId of [undefined, "mock-session", "expired"]) {
      const events = [];
      for await (const event of run(sessionId)) events.push(event);
      expect(events.map((event) => event.type)).toEqual([
        "run.started",
        "message.delta",
        "run.completed",
      ]);
    }
    expect(bindings).toEqual(["mock-session", "mock-session", "mock-session"]);
  } finally {
    await processes.terminateAll();
  }
});

it("reports an ACP process that exits before startup without throwing AggregateError", async () => {
  const processes = new ActiveProcessRegistry();
  const runner = createAcpRun("gemini", async () => ({
    command: process.execPath,
    args: ["-e", "process.exit(9)"],
  }));
  const events: StreamEvent[] = [];
  await expect(
    (async () => {
      for await (const event of runner({
        runId: "early-exit",
        request: { sessionId: "s", conversationId: "c", prompt: "finish" },
        config: codexRunnerConfigSchema.parse({}),
        reasoningEffort: "default",
        signal: new AbortController().signal,
        handoffSummary: "",
        attachments: [],
        processes,
        setSessionBinding: () => {},
      }))
        events.push(event);
    })(),
  ).resolves.toBeUndefined();
  expect(events.at(-1)?.type).toBe("run.failed");
});

it("launches managed Claude ACP with its isolated home and API key", async () => {
  const home = await mkdtemp(join(tmpdir(), "zora-claude-acp-"));
  const processes = new ActiveProcessRegistry();
  try {
    await writeFile(join(home, "api-key"), "fixture-key", { mode: 0o600 });
    const mock = pathToFileURL(
      resolve("../../tests/server/agent/runners/mock-acp-agent.mjs"),
    ).href;
    const script = `if (process.env.HOME !== ${JSON.stringify(home)} || process.env.CLAUDE_CONFIG_DIR !== ${JSON.stringify(home)} || process.env.ANTHROPIC_API_KEY !== "fixture-key") process.exit(2); await import("node:fs/promises").then(fs => fs.writeFile(process.env.HOME + "/.claude.json", "fixture")); await import(${JSON.stringify(mock)});`;
    const runner = createAcpRun("claude-acp", async () => ({
      command: process.execPath,
      args: ["--input-type=module", "-e", script],
    }));
    const events = [];
    for await (const event of runner({
      runId: "run",
      request: { sessionId: "s", conversationId: "c", prompt: "finish" },
      config: codexRunnerConfigSchema.parse({}),
      reasoningEffort: "default",
      handoffSummary: "",
      signal: new AbortController().signal,
      attachments: [],
      processes,
      managedAccountHome: home,
      setSessionBinding: () => {},
    }))
      events.push(event);
    expect(events.at(-1)?.type).toBe("run.completed");
    expect(await readFile(join(home, ".claude.json"), "utf8")).toBe("fixture");
  } finally {
    await processes.terminateAll();
    await rm(home, { recursive: true, force: true });
  }
});

it("discovers ACP efforts and sets the advertised raw value after model selection", async () => {
  const script = `
    const lines = require("node:readline").createInterface({ input: process.stdin });
    const model = { id: "model", type: "select", category: "model", currentValue: "first", options: [{ value: "first", name: "First" }, { value: "second", name: "Second" }] };
    const thought = { id: "effort", type: "select", category: "thought_level", currentValue: "LOW", options: [{ group: "levels", name: "Levels", options: ["LOW", "MED", "HIGH", "EXTRA_HIGH", "MAX", "ULTRA", "MIN", "NONE", "Future_Level", "bad value"].map(value => ({ value, name: value })) }] };
    let applied;
    lines.on("line", line => {
      const { id, method, params } = JSON.parse(line);
      let result;
      if (method === "initialize") result = { protocolVersion: 1 };
      if (method === "session/new") result = { sessionId: "fixture", configOptions: [model, thought] };
      if (method === "session/set_config_option") {
        applied = params.value;
        result = { configOptions: [model, thought] };
      }
      if (method === "session/prompt") {
        const geminiDir = process.argv.indexOf("--gemini-dir");
        const appDataDir = process.argv.indexOf("--app-data-dir");
        if (geminiDir < 0 || appDataDir < 0 || !process.argv[geminiDir + 1] || !process.argv[appDataDir + 1]) process.exit(8);
        if (applied !== "Future_Level") process.exit(7);
        result = { stopReason: "end_turn" };
      }
      if (result) console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  `;
  const launch = async () => ({
    command: process.execPath,
    args: ["-e", script, "--"],
  });
  const processes = new ActiveProcessRegistry();
  const auth = createAcpAuthService(launch, processes, async () => ({}));
  const dataRoot = await mkdtemp(join(tmpdir(), "agy-run-test-"));
  try {
    const catalog = await auth.models("antigravity-acp", "system");
    expect(catalog.models).toHaveLength(2);
    expect(catalog.models[0]?.thinking?.efforts).toEqual([
      "default",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
      "minimal",
      "none",
      "future_level",
    ]);
    expect(catalog.models[0]?.thinking?.defaultEffort).toBe("low");
    const run = createAcpRun("antigravity-acp", launch, undefined, dataRoot);
    const events = [];
    for await (const event of run({
      runId: "thinking",
      request: { sessionId: "s", conversationId: "c", prompt: "finish" },
      config: codexRunnerConfigSchema.parse({}),
      model: "second",
      reasoningEffort: "future_level",
      handoffSummary: "",
      signal: new AbortController().signal,
      attachments: [],
      processes,
      setSessionBinding: () => {},
    }))
      events.push(event);
    expect(events.at(-1)?.type).toBe("run.completed");
  } finally {
    await processes.terminateAll();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
