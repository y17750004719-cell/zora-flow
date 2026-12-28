import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import {
  type AgentCatalogItem,
  type AgentConfig,
  agentConfigSchema,
} from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";
import { createAgentDetector } from "../../../apps/server/src/agent-registry/detector.js";
import {
  resolveCliBinary,
  spawnCliCommand,
} from "../../../apps/server/src/agent/cli-resolver.js";
const roots: string[] = [];
async function root() {
  const dir = await mkdtemp(join(tmpdir(), "zora-detector-"));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
async function binary(path: string) {
  await writeFile(path, "fixture");
  await chmod(path, 0o700);
}
const config = (extra: object = {}) =>
  agentConfigSchema.parse({
    accounts: [
      {
        id: "system",
        kind: "system",
        paused: false,
        createdAt: "2026-12-22T00:00:00.000Z",
      },
    ],
    ...extra,
  });
it("probes at most six candidates at once, caches and honors refresh", async () => {
  const dir = await root();
  const bin = join(dir, "bin");
  await mkdir(bin);
  const catalog: AgentCatalogItem[] = [];
  for (let i = 0; i < 13; i++) {
    const id = `fixture${i}`;
    await binary(join(bin, id));
    catalog.push({ id, name: id, version: "2.0.0", distribution: {} });
  }
  let active = 0;
  let max = 0;
  const probe = vi.fn(async () => {
    active++;
    max = Math.max(max, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return "1.0.0";
  });
  const detector = createAgentDetector(dir, {
    path: bin,
    home: dir,
    probeVersion: probe,
  });
  const first = await detector.detect(catalog, {});
  expect(max).toBe(6);
  expect(
    first.every(
      (item) =>
        item.sources[0]?.source === "system" &&
        item.sources[0]?.updateAvailable,
    ),
  ).toBe(true);
  await detector.detect(catalog, {});
  expect(probe).toHaveBeenCalledTimes(13);
  await detector.detect(catalog, {}, true);
  expect(probe).toHaveBeenCalledTimes(26);
});
it("combines native, system and managed probes and refuses managed symlink escape", async () => {
  const dir = await root();
  const bin = join(dir, "bin");
  await mkdir(bin);
  await binary(join(bin, "codex"));
  const runtime = join(dir, "agent-runtimes", "codex");
  await mkdir(runtime, { recursive: true });
  const managed = join(runtime, "codex");
  await binary(managed);
  const catalog: AgentCatalogItem[] = [
    { id: "codex", name: "Codex", version: "2.0.0", distribution: {} },
  ];
  const options = {
    path: bin,
    home: dir,
    probeNativeCodex: vi.fn(async () => ({
      installed: true,
      version: "1.0.0",
      binaryPath: "/native/codex",
    })),
    probeVersion: vi.fn(async () => "1.1.0"),
  };
  const detector = createAgentDetector(dir, options);
  const configs: Record<string, AgentConfig> = {
    codex: config({
      managedInstall: {
        version: "1.1.0",
        distributionType: "binary",
        executablePath: managed,
        installedAt: "2026-12-22T00:00:00.000Z",
      },
    }),
  };
  expect(
    (await detector.detect(catalog, configs))[0]?.sources.map((x) => x.source),
  ).toEqual(["native", "system", "managed"]);
  await rm(managed);
  await symlink(join(bin, "codex"), managed);
  expect(
    (await detector.detect(catalog, configs, true))[0]?.sources.map(
      (x) => x.source,
    ),
  ).toEqual(["native", "system"]);
});

it("prefers configured paths and resolves Windows where results by executable type", async () => {
  const dir = await root();
  const configured = join(dir, "manual.exe");
  const shim = join(dir, "shim");
  const cmd = join(dir, "codex.cmd");
  const exe = join(dir, "codex.exe");
  await Promise.all(
    [configured, shim, cmd, exe].map((path) => writeFile(path, "fixture")),
  );
  const execFile = vi.fn(
    (
      file: string,
      _args: string[],
      _opts: object,
      callback: (
        error: Error | null,
        result: { stdout: string; stderr: string },
      ) => void,
    ) => {
      callback(null, { stdout: `${shim}\r\n${cmd}\r\n${exe}\r\n`, stderr: "" });
      return {} as never;
    },
  );
  await expect(
    resolveCliBinary("codex", configured, {
      platform: "win32",
      pathApi: posix,
      env: { PATH: "", PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      execFile: execFile as never,
    }),
  ).resolves.toBe(configured);
  await expect(
    resolveCliBinary("codex", undefined, {
      platform: "win32",
      pathApi: posix,
      env: { PATH: "", PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      execFile: execFile as never,
    }),
  ).resolves.toBe(exe);
});

it("keeps PATH candidates ahead of desktop installs and filters where by PATHEXT", async () => {
  const pathCmd = "C:\\tools\\codex.cmd";
  const desktopExe = "C:\\local\\OpenAI\\Codex\\bin\\hash\\codex.exe";
  const ignoredExe = "C:\\tools\\codex.exe";
  const fs = {
    access: vi.fn(),
    readdir: vi.fn(async (path: string) =>
      path === "C:\\local\\OpenAI\\Codex\\bin"
        ? [{ name: "hash", isDirectory: () => true }]
        : [],
    ),
    stat: vi.fn(async (path: string) => ({
      isFile: () => [pathCmd, desktopExe, ignoredExe].includes(path),
      mtimeMs: 1,
    })),
  };
  const execFile = vi.fn(
    (
      _file: string,
      _args: string[],
      _opts: object,
      callback: (
        error: Error | null,
        result: { stdout: string; stderr: string },
      ) => void,
    ) => {
      callback(null, { stdout: `${ignoredExe}\r\n${pathCmd}\r\n`, stderr: "" });
      return {} as never;
    },
  );
  await expect(
    resolveCliBinary("codex", undefined, {
      platform: "win32",
      pathApi: win32,
      env: { LOCALAPPDATA: "C:\\local", PATH: "C:\\tools", PATHEXT: ".CMD" },
      fs: fs as never,
      execFile: execFile as never,
    }),
  ).resolves.toBe(pathCmd);
});

it("quotes Windows batch shims and leaves executables direct", () => {
  const batch = spawnCliCommand(
    "C:\\Codex App\\codex.cmd",
    ["app-server", "value with spaces", 'quoted "value"'],
    "win32",
    { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
  );
  expect(batch.command).toBe("C:\\Windows\\System32\\cmd.exe");
  expect(batch.windowsVerbatimArguments).toBe(true);
  expect(batch.args.slice(0, -1)).toEqual(["/d", "/s", "/v:off", "/c"]);
  expect(batch.args.at(-1)).toContain("C:\\Codex^ App\\codex.cmd");
  expect(batch.args.at(-1)).toContain("value^^^ with^^^ spaces");
  expect(
    spawnCliCommand("C:\\Codex App\\codex.exe", ["app-server"], "win32"),
  ).toEqual({
    command: "C:\\Codex App\\codex.exe",
    args: ["app-server"],
    windowsVerbatimArguments: false,
  });
  for (const invalid of ["one\r\ntwo", "one\ntwo", "one\0two"]) {
    expect(() =>
      spawnCliCommand("C:\\bin\\codex.cmd", [invalid], "win32"),
    ).toThrow("Invalid Windows batch argument");
  }
});

it.each(["darwin", "linux"] as const)(
  "preserves %s CLI lookup",
  async (platform) => {
    const dir = await root();
    const binaryPath = join(dir, "codex");
    await binary(binaryPath);
    const execFile = vi.fn(
      (
        file: string,
        _args: string[],
        _opts: object,
        callback: (
          error: Error | null,
          result: { stdout: string; stderr: string },
        ) => void,
      ) => {
        callback(null, { stdout: `${binaryPath}\r\n`, stderr: "" });
        return {} as never;
      },
    );
    await expect(
      resolveCliBinary("codex", undefined, {
        platform,
        env: { PATH: "", HOME: dir },
        execFile: execFile as never,
      }),
    ).resolves.toBe(binaryPath);
  },
);

it("uses the Windows resolver from the agent detector", async () => {
  const dir = await root();
  const binaryPath = join(dir, "codex.exe");
  await writeFile(binaryPath, "fixture");
  const detector = createAgentDetector(dir, {
    platform: "win32",
    pathApi: posix,
    path: "",
    home: dir,
    probeVersion: async () => "1.0.0",
  });
  const catalog: AgentCatalogItem[] = [
    { id: "codex", name: "Codex", version: "1.0.0", distribution: {} },
  ];
  const configs = { codex: config({ binaryPath }) };
  await expect(detector.detect(catalog, configs)).resolves.toMatchObject([
    {
      sources: [
        { source: "native", executablePath: binaryPath },
        { source: "system", executablePath: binaryPath },
      ],
    },
  ]);
});

it("does not report a configured executable that fails its version probe", async () => {
  const dir = await root();
  const binaryPath = join(dir, "codex.exe");
  await writeFile(binaryPath, "not a CLI");
  const detector = createAgentDetector(dir, {
    platform: "win32",
    pathApi: posix,
    path: "",
    home: dir,
    probeVersion: async () => {
      throw new Error("invalid executable");
    },
  });
  const catalog: AgentCatalogItem[] = [
    { id: "codex", name: "Codex", version: "1.0.0", distribution: {} },
  ];
  expect(
    (await detector.detect(catalog, { codex: config({ binaryPath }) }))[0]
      ?.sources,
  ).toEqual([]);
});

it("checks npm, pnpm, Scoop, cargo, and WinGet locations", async () => {
  const local = "C:\\Users\\u\\AppData\\Local";
  const rootDir = "C:\\Users\\u";
  const candidates = [
    [
      "npm",
      { APPDATA: "C:\\Users\\u\\AppData\\Roaming" },
      "C:\\Users\\u\\AppData\\Roaming\\npm\\codex.exe",
    ],
    ["pnpm", { PNPM_HOME: "C:\\tools\\pnpm" }, "C:\\tools\\pnpm\\codex.exe"],
    [
      "Scoop",
      { USERPROFILE: rootDir },
      "C:\\Users\\u\\scoop\\shims\\codex.exe",
    ],
    ["cargo", { USERPROFILE: rootDir }, "C:\\Users\\u\\.cargo\\bin\\codex.exe"],
    [
      ".local",
      { USERPROFILE: rootDir },
      "C:\\Users\\u\\.local\\bin\\codex.exe",
    ],
  ] as const;
  for (const [, env, expected] of candidates) {
    const fs = {
      access: vi.fn(),
      readdir: vi.fn(async () => []),
      stat: vi.fn(async (path: string) => ({
        isFile: () => path === expected,
        mtimeMs: 1,
      })),
    };
    const execFile = vi.fn(
      (
        _file: string,
        _args: string[],
        _opts: object,
        callback: (
          error: Error,
          result: { stdout: string; stderr: string },
        ) => void,
      ) => {
        callback(Object.assign(new Error("missing"), { code: "ENOENT" }), {
          stdout: "",
          stderr: "",
        });
        return {} as never;
      },
    );
    await expect(
      resolveCliBinary("codex", undefined, {
        platform: "win32",
        pathApi: win32,
        env: { LOCALAPPDATA: local, PATH: "", ...env },
        fs: fs as never,
        execFile: execFile as never,
      }),
      candidates.map(([name]) => name).join(", "),
    ).resolves.toBe(expected);
  }
  const wingetExpected = win32.join(
    local,
    "Microsoft",
    "WinGet",
    "Packages",
    "OpenAI.Codex",
    "codex.exe",
  );
  const wingetFs = {
    access: vi.fn(),
    readdir: vi.fn(async (path: string) =>
      path.endsWith("Packages")
        ? [{ name: "OpenAI.Codex", isDirectory: () => true }]
        : [],
    ),
    stat: vi.fn(async (path: string) => ({
      isFile: () => path === wingetExpected,
      mtimeMs: 1,
    })),
  };
  const execFile = vi.fn(
    (
      _file: string,
      _args: string[],
      _opts: object,
      callback: (
        error: Error,
        result: { stdout: string; stderr: string },
      ) => void,
    ) => {
      callback(Object.assign(new Error("missing"), { code: "ENOENT" }), {
        stdout: "",
        stderr: "",
      });
      return {} as never;
    },
  );
  await expect(
    resolveCliBinary("codex", undefined, {
      platform: "win32",
      pathApi: win32,
      env: { LOCALAPPDATA: local, PATH: "" },
      fs: wingetFs as never,
      execFile: execFile as never,
    }),
  ).resolves.toBe(wingetExpected);
});

it("chooses the newest versioned Windows Codex install and direct executable", async () => {
  const rootPath = win32.join(
    "C:\\Users\\u",
    "AppData",
    "Local",
    "OpenAI",
    "Codex",
    "bin",
  );
  const old = win32.join(rootPath, "0.9.0");
  const newest = win32.join(rootPath, "1.0.0-hash");
  const direct = win32.join(rootPath, "codex.exe");
  const fs = {
    access: vi.fn(),
    readdir: vi.fn(async (path: string) =>
      path === rootPath
        ? [
            { name: "0.9.0", isDirectory: () => true },
            { name: "1.0.0-hash", isDirectory: () => true },
          ]
        : [],
    ),
    stat: vi.fn(async (path: string) => ({
      isFile: () =>
        path === win32.join(old, "codex.exe") ||
        path === win32.join(newest, "codex.exe") ||
        path === direct,
      mtimeMs: path === newest ? 3 : 1,
    })),
  };
  const execFile = vi.fn(
    (
      file: string,
      _args: string[],
      _opts: object,
      callback: (
        error: Error | null,
        result: { stdout: string; stderr: string },
      ) => void,
    ) => {
      callback(Object.assign(new Error("not found"), { code: "ENOENT" }), {
        stdout: "",
        stderr: "",
      });
      return {} as never;
    },
  );
  await expect(
    resolveCliBinary("codex", undefined, {
      platform: "win32",
      pathApi: win32,
      env: {
        LOCALAPPDATA: win32.dirname(win32.dirname(win32.dirname(rootPath))),
        PATH: "",
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
      },
      fs: fs as never,
      execFile: execFile as never,
    }),
  ).resolves.toBe(win32.join(newest, "codex.exe"));
});

it("shares its six-probe limit across concurrent refresh requests", async () => {
  const dir = await root();
  const bin = join(dir, "bin");
  await mkdir(bin);
  const catalog: AgentCatalogItem[] = [];
  for (let i = 0; i < 8; i++) {
    const id = `parallel${i}`;
    await binary(join(bin, id));
    catalog.push({ id, name: id, version: "1.0.1", distribution: {} });
  }
  let active = 0;
  let max = 0;
  const probeVersion = async () => {
    active++;
    max = Math.max(max, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return "1.0.0";
  };
  const detector = createAgentDetector(dir, {
    path: bin,
    home: dir,
    probeVersion,
  });
  await Promise.all([
    detector.detect(catalog, {}, true),
    detector.detect(catalog, {}, true),
  ]);
  expect(max).toBe(6);
});
