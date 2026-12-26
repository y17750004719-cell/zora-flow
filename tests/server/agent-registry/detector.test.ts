import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentCatalogItem,
  type AgentConfig,
  agentConfigSchema,
} from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";
import { createAgentDetector } from "../../../apps/server/src/agent-registry/detector.js";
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
