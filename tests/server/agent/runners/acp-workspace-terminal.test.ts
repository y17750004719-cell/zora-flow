import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ActiveProcessRegistry } from "../../../../apps/server/src/agent/process-registry.js";
import { createWorkspaceTerminals } from "../../../../apps/server/src/agent/runners/acp/workspace-terminal.js";

it("limits terminal output, checks session ownership and rejects paths outside the workspace", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "acp-terminal-test-"));
  const processes = new ActiveProcessRegistry();
  const terminals = createWorkspaceTerminals(
    workspace,
    { PATH: process.env.PATH },
    processes,
    "run",
  );
  try {
    await expect(
      terminals.create({ sessionId: "s", command: process.execPath, cwd: "/" }),
    ).rejects.toThrow("Workspace path denied");
    const { terminalId } = await terminals.create({
      sessionId: "s",
      command: process.execPath,
      args: ["-e", "process.stdout.write('a😀bc')"],
      outputByteLimit: 5,
    });
    await terminals.wait("s", terminalId);
    expect(terminals.output("s", terminalId)).toMatchObject({
      output: "bc",
      truncated: true,
    });
    expect(() => terminals.output("other", terminalId)).toThrow(
      "Unknown terminal",
    );
    await terminals.release("s", terminalId);
  } finally {
    await terminals.close();
    await processes.terminateAll();
    await rm(workspace, { recursive: true, force: true });
  }
});
