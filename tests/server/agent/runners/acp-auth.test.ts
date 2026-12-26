import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { ActiveProcessRegistry } from "../../../../apps/server/src/agent/process-registry.js";
import { createAcpAuthService } from "../../../../apps/server/src/agent/runners/acp/auth.js";

it("authenticates only an advertised method and closes its child process", async () => {
  const processes = new ActiveProcessRegistry();
  const service = createAcpAuthService(
    async () => ({
      command: process.execPath,
      args: [
        fileURLToPath(new URL("./mock-acp-auth-agent.mjs", import.meta.url)),
      ],
    }),
    processes,
  );
  try {
    expect(await service.models("fixture", "system")).toEqual({
      defaultModel: "m1",
      models: [
        { id: "m1", displayName: "Model One" },
        { id: "m2", displayName: "Model Two" },
      ],
    });
    const session = await service.open("fixture");
    expect(session.methods[0]).toEqual({ id: "browser", name: "Browser" });
    expect(session.methods[1]).toMatchObject({
      id: "terminal",
      name: "Terminal",
      terminalCommand: expect.stringContaining("FIXTURE="),
    });
    expect(() => service.start(session.id, "terminal")).toThrow();
    expect(() => service.start(session.id, "not-advertised")).toThrow();
    expect(service.start(session.id, "browser")).toEqual({ status: "pending" });
    await expect.poll(() => service.get(session.id)?.status).toBe("completed");
    await service.close(session.id);
    expect(service.get(session.id)).toBeNull();
  } finally {
    await service.dispose();
    await processes.terminateAll();
  }
});
