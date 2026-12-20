import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { PROJECT_ROOT } from "../../../../apps/server/src/config/data-root.js";
import { assertServicesStopped } from "../../../../apps/server/src/database/maintenance/services-stopped.js";

const { execute, readFile, readlink } = vi.hoisted(() => ({
  execute: vi.fn(),
  readFile: vi.fn(),
  readlink: vi.fn(),
}));
vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");
  return { execFile: Object.assign(() => {}, { [promisify.custom]: execute }) };
});
vi.mock("node:fs/promises", () => ({ readFile, readlink }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

function noRunner() {
  readFile.mockRejectedValue(
    Object.assign(new Error("not found"), { code: "ENOENT" }),
  );
}

it("refuses an active API port before inspecting or touching data", async () => {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("No listening port");
    await expect(assertServicesStopped("unused", address.port)).rejects.toThrow(
      /Stop Zora.*port/,
    );
    expect(readFile).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});

it("blocks a live dev runner and tolerates a dead PID file", async () => {
  readFile.mockResolvedValue(String(process.pid));
  await expect(assertServicesStopped("unused", 0)).rejects.toThrow(
    /dev runner PID/,
  );
  readFile.mockResolvedValue("123456789");
  vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(new Error("gone"), { code: "ESRCH" });
  });
  execute.mockResolvedValue({ stdout: "" });
  await expect(assertServicesStopped("unused", 0)).resolves.toBeUndefined();
});

it("uses Windows CIM without POSIX utilities and catches workers without a listening API", async () => {
  noRunner();
  vi.stubGlobal("process", { ...process, platform: "win32" });
  execute.mockResolvedValueOnce({
    stdout: JSON.stringify({
      ProcessId: 1234,
      CommandLine: '"node.exe" --watch src\\worker.ts',
    }),
  });
  await expect(assertServicesStopped("unused", 0)).rejects.toThrow(/PID 1234/);
  expect(execute.mock.calls[0]?.[0]).toBe("powershell.exe");
  execute.mockResolvedValueOnce({ stdout: "" });
  await expect(assertServicesStopped("unused", 0)).resolves.toBeUndefined();
  execute.mockRejectedValueOnce(new Error("CIM unavailable"));
  await expect(assertServicesStopped("unused", 0)).rejects.toThrow(
    "CIM unavailable",
  );
});

it("detects project workers on Linux even when the data directory is elsewhere", async () => {
  noRunner();
  vi.stubGlobal("process", { ...process, platform: "linux" });
  execute.mockResolvedValue({ stdout: "1234 node --watch src/worker.ts" });
  readlink.mockResolvedValue(join(PROJECT_ROOT, "apps/server"));
  await expect(
    assertServicesStopped("/other-data-location", 0),
  ).rejects.toThrow(/PID 1234/);
  readlink.mockResolvedValue("/unrelated/project");
  await expect(
    assertServicesStopped("/other-data-location", 0),
  ).resolves.toBeUndefined();
});
