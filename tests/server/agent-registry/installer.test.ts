import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { extractDistribution } from "../../../apps/server/src/agent-registry/install-archive.js";
import {
  downloadDistribution,
  fetchSidecarChecksum,
} from "../../../apps/server/src/agent-registry/install-download.js";

it("verifies an optional checksum sidecar and rejects malformed metadata", async () => {
  const hash = createHash("sha256").update("fixture").digest("hex");
  expect(
    await fetchSidecarChecksum(
      "https://example.com/file",
      async () => new Response(`${hash}  file\n`),
    ),
  ).toBe(hash);
  expect(
    await fetchSidecarChecksum(
      "https://example.com/file",
      async () => new Response(null, { status: 404 }),
    ),
  ).toBeUndefined();
  await expect(
    fetchSidecarChecksum(
      "https://example.com/file",
      async () => new Response(`${hash}  other`),
    ),
  ).rejects.toThrow("Invalid checksum sidecar");
});

it("rejects unsafe executable members before extraction", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-member-"));
  try {
    const archive = join(root, "file");
    await writeFile(archive, "fixture");
    for (const cmd of [
      "./agent",
      "x/../agent",
      "C:/agent",
      "/agent",
      "x//agent",
    ])
      await expect(
        extractDistribution(
          archive,
          "https://example.com/file",
          join(root, "output"),
          cmd,
        ),
      ).rejects.toThrow("Unsafe executable path");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("streams checksums, rejects mismatches and removes partial files", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-install-test-"));
  try {
    const target = join(root, "download");
    const open = async () => new Response("fixture");
    const hash = createHash("sha256").update("fixture").digest("hex");
    expect(
      await downloadDistribution("https://example.com/file", target, hash, {
        open,
      }),
    ).toEqual({ verified: true });
    expect(await readFile(target, "utf8")).toBe("fixture");
    await rm(target);
    await expect(
      downloadDistribution("https://example.com/file", target, "0".repeat(64), {
        open,
      }),
    ).rejects.toThrow("checksum mismatch");
    await expect(readFile(target)).rejects.toThrow();
    await expect(
      downloadDistribution("http://127.0.0.1/file", target, hash, { open }),
    ).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects unsafe redirects and oversized streams", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-download-test-"));
  try {
    const target = join(root, "archive");
    await expect(
      downloadDistribution("https://example.com/file", target, undefined, {
        open: async () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://evil.example/file" },
          }),
      }),
    ).rejects.toThrow("Untrusted");
    await expect(
      downloadDistribution("https://example.com/file", target, undefined, {
        maxBytes: 3,
        open: async () => new Response("1234"),
      }),
    ).rejects.toThrow("too large");
    await expect(readFile(target)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("installs and rolls back an update before safely uninstalling", async () => {
  const { createAgentInstaller } = await import(
    "../../../apps/server/src/agent-registry/installer.js"
  );
  const { createRuntimeAgentRunnerConfigStore } = await import(
    "../../../apps/server/src/config/runtime-agent-runner-config.js"
  );
  const { readdir } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "zora-install-test-"));
  try {
    const store = createRuntimeAgentRunnerConfigStore(root);
    await store.initialize();
    let body = "fixture";
    const item = {
      id: "demo",
      name: "Demo",
      version: "1.0.0",
      distribution: {
        binary: {
          fixture: {
            archive: "https://example.com/demo",
            cmd: "demo",
            sha256: createHash("sha256").update(body).digest("hex"),
          },
        },
      },
    };
    const installer = createAgentInstaller(root, {
      store,
      platform: "fixture",
      getCatalog: async () => [item],
      open: async () => new Response(body),
    });
    const installed = await installer.install("demo");
    expect(await readFile(installed.executablePath, "utf8")).toBe("fixture");
    body = "corrupt";
    await expect(installer.update("demo")).rejects.toThrow("checksum mismatch");
    expect(store.getState().agents.demo?.managedInstall?.executablePath).toBe(
      installed.executablePath,
    );
    expect(
      await readdir(join(root, "agent-runtimes", "demo", "versions")),
    ).toHaveLength(1);
    await installer.uninstall("demo");
    expect(store.getState().agents.demo?.managedInstall).toBeUndefined();
    await expect(readFile(installed.executablePath)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("accepts supported archives and rejects traversal and links", async () => {
  const { execFileSync } = await import("node:child_process");
  const { writeFile } = await import("node:fs/promises");
  const { extractDistribution } = await import(
    "../../../apps/server/src/agent-registry/install-archive.js"
  );
  const root = await mkdtemp(join(tmpdir(), "zora-archive-test-"));
  try {
    const script = `import sys,tarfile,zipfile,io,os
root=sys.argv[1]
for ext,mode in [('tar.gz','w:gz'),('tar.bz2','w:bz2')]:
 for variant in ['good','traversal','link']:
  with tarfile.open(os.path.join(root,variant+'.'+ext),mode) as t:
   i=tarfile.TarInfo('../escape' if variant=='traversal' else 'agent')
   if variant=='link': i.type=tarfile.SYMTYPE; i.linkname='/tmp/escape'
   else: i.size=4
   t.addfile(i,None if variant=='link' else io.BytesIO(b'test'))
for variant in ['good','traversal','link']:
 with zipfile.ZipFile(os.path.join(root,variant+'.zip'),'w') as z:
  i=zipfile.ZipInfo('../escape' if variant=='traversal' else 'agent')
  i.create_system=3
  i.external_attr=((0o120777 if variant=='link' else 0o100700)<<16)
  z.writestr(i,'/tmp/escape' if variant=='link' else 'test')
`;
    const generator = join(root, "generate.py");
    await writeFile(generator, script);
    execFileSync("python3", [generator, root]);
    for (const ext of ["tar.gz", "tar.bz2", "zip"]) {
      const output = join(root, `out-${ext}`);
      const good = await extractDistribution(
        join(root, `good.${ext}`),
        `https://example.com/good.${ext}`,
        output,
        "agent",
      );
      expect(await readFile(good, "utf8")).toBe("test");
      for (const variant of ["traversal", "link"])
        await expect(
          extractDistribution(
            join(root, `${variant}.${ext}`),
            `https://example.com/${variant}.${ext}`,
            join(root, `out-${variant}-${ext}`),
            "agent",
          ),
        ).rejects.toThrow();
    }
    await expect(readFile(join(root, "escape"))).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("isolates package installer arguments and rejects symlinked runtime roots", async () => {
  const { createAgentInstaller } = await import(
    "../../../apps/server/src/agent-registry/installer.js"
  );
  const { createRuntimeAgentRunnerConfigStore } = await import(
    "../../../apps/server/src/config/runtime-agent-runner-config.js"
  );
  const { mkdir, realpath, symlink, writeFile } = await import(
    "node:fs/promises"
  );
  const root = await mkdtemp(join(tmpdir(), "zora-package-test-"));
  const outside = await mkdtemp(join(tmpdir(), "zora-package-outside-"));
  try {
    const store = createRuntimeAgentRunnerConfigStore(root);
    await store.initialize();
    for (const type of ["npx", "uvx"] as const) {
      const pkg = type === "npx" ? "fixture@1.0.0" : "fixture==1.0.0";
      const entry = {
        id: `fixture-${type}`,
        name: "Fixture",
        version: "1.0.0",
        distribution: { [type]: { package: pkg } },
      };
      const calls: {
        file: string;
        args: string[];
        env: NodeJS.ProcessEnv;
        cwd: string;
      }[] = [];
      const installer = createAgentInstaller(root, {
        store,
        getCatalog: async () => [entry],
        exec: async (file, args, options) => {
          calls.push({ file, args, ...options });
          if (type === "npx") {
            await mkdir(join(options.cwd, "node_modules", "fixture"), {
              recursive: true,
            });
            await mkdir(join(options.cwd, "node_modules", ".bin"));
            await writeFile(
              join(options.cwd, "node_modules", "fixture", "package.json"),
              JSON.stringify({ bin: { fixture: "index.js" } }),
            );
            await writeFile(
              join(options.cwd, "node_modules", "fixture", "index.js"),
              "test",
            );
            await symlink(
              "../fixture/index.js",
              join(options.cwd, "node_modules", ".bin", "fixture"),
            );
          } else {
            await mkdir(join(options.cwd, "bin"));
            await writeFile(join(options.cwd, "bin", "fixture"), "test");
          }
        },
      });
      const result = await installer.install(entry.id);
      expect(result.executablePath.startsWith(await realpath(root))).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.file).toBe(type === "npx" ? "npm" : "uv");
      expect(calls[0]?.args.at(-1)).toBe(pkg);
      expect(calls[0]?.env.HOME).toBe(calls[0]?.cwd);
      expect(calls[0]?.env.CODEX_HOME).toBeUndefined();
      expect(calls[0]?.env.CLAUDE_CONFIG_DIR).toBeUndefined();
      await installer.uninstall(entry.id);
    }
    await rm(join(root, "agent-runtimes"), { recursive: true });
    await symlink(outside, join(root, "agent-runtimes"));
    const blocked = createAgentInstaller(root, {
      store,
      getCatalog: async () => [],
    });
    await expect(blocked.uninstall("fixture")).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

it("keeps the active version when committing an update fails", async () => {
  const { createAgentInstaller } = await import(
    "../../../apps/server/src/agent-registry/installer.js"
  );
  const { createRuntimeAgentRunnerConfigStore } = await import(
    "../../../apps/server/src/config/runtime-agent-runner-config.js"
  );
  const { readdir } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "zora-update-test-"));
  try {
    const store = createRuntimeAgentRunnerConfigStore(root);
    await store.initialize();
    const item = {
      id: "fixture",
      name: "Fixture",
      version: "1",
      distribution: {
        binary: {
          fixture: { archive: "https://example.com/file", cmd: "agent" },
        },
      },
    };
    const installer = createAgentInstaller(root, {
      store,
      platform: "fixture",
      getCatalog: async () => [item],
      open: async (url) =>
        url.endsWith(".sha256")
          ? new Response(null, { status: 404 })
          : new Response("binary"),
    });
    const original = await installer.install("fixture");
    const failingStore = {
      ...store,
      setManagedInstall: async () => {
        throw new Error("commit failed");
      },
    };
    const update = createAgentInstaller(root, {
      store: failingStore,
      platform: "fixture",
      getCatalog: async () => [item],
      open: async (url) =>
        url.endsWith(".sha256")
          ? new Response(null, { status: 404 })
          : new Response("new"),
    });
    await expect(update.update("fixture")).rejects.toThrow("commit failed");
    expect(
      store.getState().agents.fixture?.managedInstall?.executablePath,
    ).toBe(original.executablePath);
    expect(await readFile(original.executablePath, "utf8")).toBe("binary");
    expect(
      await readdir(join(root, "agent-runtimes", "fixture", "versions")),
    ).toHaveLength(1);
    await expect(update.uninstall("fixture")).rejects.toThrow("commit failed");
    expect(await readFile(original.executablePath, "utf8")).toBe("binary");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("blocks loopback targets before opening a connection", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-ssrf-test-"));
  try {
    await expect(
      downloadDistribution("https://127.0.0.1/private", join(root, "file")),
    ).rejects.toThrow();
    await expect(readFile(join(root, "file"))).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
