import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ActiveProcessRegistry } from "../../../../apps/server/src/agent/process-registry.js";
import { CodexAppServerClient } from "../../../../apps/server/src/agent/runners/codex/app-server-client.js";
import { writeMockCodex } from "./mock-codex.js";

it("handles fragmented replies, handshake, approvals and request failures", async () => {
  const root = await mkdtemp(join(tmpdir(), "mock-codex-"));
  const binary = await writeMockCodex(
    root,
    `
    if (request.method === "initialize") {
      process.stdout.write('{"id":' + request.id);
      setImmediate(() => process.stdout.write(',"result":{"ready":true}}\\n'));
    } else if (request.method === "initialized") {
      send({ id: "approval", method: "item/permissions/requestApproval" });
    } else if (request.id === "approval") {
      notify("approval-result", request.result);
    } else if (request.method === "pid") reply(process.pid);
    else if (request.method === "crash") process.exit(8);
    else if (request.method !== "timeout") reply(request.method);
  `,
  );
  let approve: (value: unknown) => void = () => {};
  const approval = new Promise((resolve) => {
    approve = resolve;
  });
  const client = new CodexAppServerClient(
    binary,
    { args: [], cwd: root, env: {} },
    new ActiveProcessRegistry(),
    "run",
    (method, params) => {
      if (method === "approval-result") approve(params);
    },
  );
  try {
    await expect(client.initialize()).resolves.toEqual({ ready: true });
    await expect(approval).resolves.toEqual({ decision: "decline" });
    await expect(client.threadStart({})).resolves.toBe("thread/start");
    await expect(client.threadResume({})).resolves.toBe("thread/resume");
    await expect(client.turnStart({})).resolves.toBe("turn/start");
    await expect(client.turnInterrupt({})).resolves.toBe("turn/interrupt");
    await expect(client.request("timeout", {}, 20)).rejects.toThrow(
      "timed out",
    );
    await expect(client.request("crash")).rejects.toThrow("exited");
    const timed = new CodexAppServerClient(
      binary,
      { args: [], cwd: root, env: {} },
      new ActiveProcessRegistry(),
      "timeout-run",
    );
    let pid: number | undefined;
    try {
      pid = await timed.request<number>("pid");
      await expect(timed.request("timeout", {}, 20)).rejects.toThrow(
        "timed out",
      );
    } finally {
      await timed.close();
    }
    expect(pid).toBeGreaterThan(1);
    expect(() => process.kill(-(pid ?? 0), 0)).toThrow(/ESRCH/);
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("retains a bounded, credential-free classification of fragmented stderr on nonzero exit", async () => {
  const root = await mkdtemp(join(tmpdir(), "mock-codex-stderr-"));
  const binary = await writeMockCodex(
    root,
    `
    process.stderr.write("x".repeat(65536) + "bad TO", () => {
      process.stderr.write("ML token=fixture-secret https://user:fixture-password@example.test", () => process.exit(1));
    });
  `,
  );
  const client = new CodexAppServerClient(
    binary,
    { args: [], cwd: root, env: {} },
    new ActiveProcessRegistry(),
    "stderr",
  );
  try {
    const error = await client.initialize().catch((error: Error) => error);
    expect(error).toMatchObject({
      message: "Codex app-server exited (1). stderr: configuration.",
      cause: {
        code: 1,
        stderr: {
          category: "configuration",
          capturedBytes: 1536,
          truncated: true,
        },
      },
    });
    expect(JSON.stringify(error)).not.toMatch(
      /fixture-secret|fixture-password|example.test/,
    );
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("handles native input asynchronously while continuing to decline approvals", async () => {
  const root = await mkdtemp(join(tmpdir(), "mock-codex-input-"));
  const binary = await writeMockCodex(
    root,
    `
    if (request.method === "initialize") reply({ready:true});
    else if (request.method === "initialized") {
      send({id:"ask", method:"item/tool/requestUserInput", params:{questions:[]}});
      send({id:"approve", method:"item/permissions/requestApproval"});
    } else if (request.id === "ask" || request.id === "approve") notify(request.id, request.result);
  `,
  );
  const replies = new Map<string, unknown>();
  const client = new CodexAppServerClient(
    binary,
    { args: [], cwd: root, env: {} },
    new ActiveProcessRegistry(),
    "input-run",
    (method, params) => replies.set(method, params),
    undefined,
    (method) =>
      method === "item/tool/requestUserInput"
        ? Promise.resolve({ answers: { q: { answers: ["A"] } } })
        : undefined,
  );
  try {
    await client.initialize();
    await vi.waitFor(() => expect(replies.size).toBe(2));
    expect(replies.get("ask")).toEqual({ answers: { q: { answers: ["A"] } } });
    expect(replies.get("approve")).toEqual({ decision: "decline" });
  } finally {
    await client.close();
    await rm(root, { recursive: true, force: true });
  }
});
