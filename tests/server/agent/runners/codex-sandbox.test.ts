import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readCredentialPathsFingerprint } from "../../../../apps/server/src/agent/accounts/account-fingerprint.js";
import { allowsNativeImageGeneration } from "../../../../apps/server/src/agent/runners/codex/image-policy.js";
import { createCodexProbe } from "../../../../apps/server/src/agent/runners/codex/probe.js";
import { CodexRateLimits } from "../../../../apps/server/src/agent/runners/codex/rate-limits.js";
import * as sandbox from "../../../../apps/server/src/agent/runners/codex/sandbox.js";
import {
  buildCodexSpawnSpec,
  buildSanitizedCodexEnv,
  cleanupCodexTempDir,
  listUserCodexMcpServerNames,
  listUserCodexProviderEnvKeys,
  resolveCodexEffectivePermissionMode,
  validateCodexWorkspaceDir,
} from "../../../../apps/server/src/agent/runners/codex/sandbox.js";

import { writeMockCodex } from "./mock-codex.js";

it.each(["EBUSY", "EPERM", "ENOENT"])(
  "warns without failing when temp cleanup reports %s",
  async (code) => {
    const remove = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("cleanup failed"), { code }));
    const warn = vi.fn();
    await expect(
      cleanupCodexTempDir("fixture", remove as never, warn),
    ).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledWith("fixture", {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 120,
    });
    expect(warn).toHaveBeenCalledWith(code);
  },
);

it("surfaces unexpected temp cleanup failures", async () => {
  const remove = vi
    .fn()
    .mockRejectedValue(Object.assign(new Error("broken"), { code: "EIO" }));
  await expect(cleanupCodexTempDir("fixture", remove as never)).rejects.toThrow(
    "broken",
  );
});

it("disables native generation for locked or mentioned other models", async () => {
  const request = { sessionId: "s", conversationId: "c", prompt: "" };
  expect(allowsNativeImageGeneration(request)).toBe(true);
  expect(
    allowsNativeImageGeneration({
      ...request,
      imageGenerationPreference: { mode: "agent-native", models: [] },
    }),
  ).toBe(true);
  expect(
    allowsNativeImageGeneration({
      ...request,
      imageGenerationPreference: { mode: "auto", models: [] },
    }),
  ).toBe(true);
  expect(
    allowsNativeImageGeneration({
      ...request,
      imageGenerationPreference: { mode: "agent-native", models: [] },
      mentions: [{ mentionType: "image-model", id: "other", label: "Other" }],
    }),
  ).toBe(false);
  expect(
    allowsNativeImageGeneration({
      ...request,
      imageGenerationPreference: { mode: "manual", models: ["other"] },
    }),
  ).toBe(false);
  expect(
    allowsNativeImageGeneration({
      ...request,
      imageGenerationPreference: { mode: "auto", models: [] },
      mentions: [{ mentionType: "image-model", id: "other", label: "Other" }],
    }),
  ).toBe(false);
  const root = await mkdtemp(join(tmpdir(), "codex-image-policy-"));
  try {
    const spec = await buildCodexSpawnSpec(
      { enabled: true, defaultReasoningEffort: "default" },
      root,
      undefined,
      undefined,
      { allowNativeImageGeneration: false },
    );
    expect(spec.args).toContain("image_generation");
    expect(spec.args[spec.args.indexOf("image_generation") - 1]).toBe(
      "--disable",
    );
    await spec.cleanup();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("isolates both modes and rejects data aliases and ancestors", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-sandbox-"));
  const data = join(root, "data");
  const workspace = join(root, "workspace");
  const codexHome = join(root, "codex-home");
  try {
    await Promise.all([data, workspace, codexHome].map((path) => mkdir(path)));
    await symlink(data, join(root, "alias"));
    for (const path of [
      "/",
      homedir(),
      join(homedir(), ".ssh"),
      join(homedir(), ".codex"),
      root,
      data,
      join(root, "alias"),
    ]) {
      await expect(validateCodexWorkspaceDir(path, data)).rejects.toThrow();
    }
    await writeFile(
      join(codexHome, "config.toml"),
      [
        "[mcp_servers]",
        'inline = { command = "fixture" }',
        `'a.b c' = { command = "fixture" }`,
        '[mcp_servers."other.with-dot"]',
        'command = "do-not-copy"',
        '[mcp_servers."a\\"quote".env]',
        'NAME = "value"',
      ].join("\n"),
    );
    vi.stubEnv("CODEX_HOME", codexHome);
    vi.stubEnv("CLAUDE_CONFIG_DIR", codexHome);
    expect(buildSanitizedCodexEnv()).not.toHaveProperty("CODEX_HOME");
    expect(buildSanitizedCodexEnv()).not.toHaveProperty("CLAUDE_CONFIG_DIR");
    vi.stubEnv("OPENAI_API_KEY", "do-not-copy");
    for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"])
      vi.stubEnv(key, "fixture-proxy");
    const safe = await buildCodexSpawnSpec(
      {
        enabled: true,
        permissionMode: "safe",
        defaultReasoningEffort: "default",
      },
      data,
      { url: "http://127.0.0.1:9999/api/mcp/canvas", token: "run-token" },
      codexHome,
    );
    expect(safe.args).toEqual(
      expect.arrayContaining([
        "mcp_servers={}",
        "mcp_servers.zora_canvas.enabled=true",
        "mcp_servers.zora_canvas.tool_timeout_sec=660",
        "shell_tool",
        "unified_exec",
      ]),
    );
    expect(safe.args).toContain('web_search="live"');
    expect(safe.args).not.toContain('web_search="disabled"');
    const clearAt = safe.args.indexOf("mcp_servers={}");
    expect(safe.args[clearAt + 2]).toBe(
      String.raw`mcp_servers={"inline"={enabled=false},"a.b c"={enabled=false},"other.with-dot"={enabled=false},"a\"quote"={enabled=false}}`,
    );
    expect(safe.sandboxPolicy).toEqual({
      type: "readOnly",
      networkAccess: false,
    });
    expect(safe.env).toMatchObject({ ZORA_MCP_TOKEN: "run-token" });
    expect(safe.env.OPENAI_API_KEY).toBeUndefined();
    expect(safe.env).toMatchObject({
      HTTP_PROXY: "fixture-proxy",
      HTTPS_PROXY: "fixture-proxy",
      ALL_PROXY: "fixture-proxy",
      NO_PROXY: "fixture-proxy",
    });
    await writeFile(
      join(codexHome, "config.toml"),
      'mcp_servers = { "top.level" = { command = "fixture" }, second = { env = { NAME = "value" } } }',
    );
    await expect(listUserCodexMcpServerNames(codexHome)).resolves.toEqual([
      "top.level",
      "second",
    ]);
    await safe.cleanup();
    const write = await buildCodexSpawnSpec(
      {
        enabled: true,
        permissionMode: "workspace",
        defaultReasoningEffort: "default",
        workspaceDir: workspace,
      },
      data,
      undefined,
      codexHome,
    );
    expect(write.sandboxPolicy).toMatchObject({
      type: "workspaceWrite",
      writableRoots: [await validateCodexWorkspaceDir(workspace, data)],
    });
    expect(write.args).toContain('web_search="live"');
    expect(write.sandboxPolicy).toMatchObject({ networkAccess: false });
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it("resolves permissionMode inherit to safe by default without requiring workspaceDir", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-sandbox-inherit-"));
  const data = join(root, "data");
  const workspace = join(root, "workspace");
  const codexHome = join(root, "codex-home");
  try {
    await Promise.all([data, workspace, codexHome].map((path) => mkdir(path)));
    expect(resolveCodexEffectivePermissionMode("inherit")).toBe("safe");
    expect(resolveCodexEffectivePermissionMode("inherit", "safe")).toBe("safe");
    expect(resolveCodexEffectivePermissionMode("inherit", "workspace")).toBe(
      "workspace",
    );
    const inheritedSafe = await buildCodexSpawnSpec(
      {
        enabled: true,
        permissionMode: "inherit",
        defaultReasoningEffort: "default",
      },
      data,
      undefined,
      codexHome,
      { globalPermissionMode: "safe" },
    );
    expect(inheritedSafe.sandbox).toBe("read-only");
    expect(inheritedSafe.sandboxPolicy).toEqual({
      type: "readOnly",
      networkAccess: false,
    });
    expect(inheritedSafe.args).toEqual(
      expect.arrayContaining(["shell_tool", "unified_exec"]),
    );
    await inheritedSafe.cleanup();

    const forcedSafe = await buildCodexSpawnSpec(
      {
        enabled: true,
        permissionMode: "workspace",
        defaultReasoningEffort: "default",
      },
      data,
      undefined,
      codexHome,
      { effectivePermissionMode: "safe" },
    );
    expect(forcedSafe.sandbox).toBe("read-only");
    await forcedSafe.cleanup();

    const inheritedWorkspace = await buildCodexSpawnSpec(
      {
        enabled: true,
        permissionMode: "inherit",
        defaultReasoningEffort: "default",
        workspaceDir: workspace,
      },
      data,
      undefined,
      codexHome,
      { globalPermissionMode: "workspace" },
    );
    expect(inheritedWorkspace.sandbox).toBe("workspace-write");
    expect(inheritedWorkspace.sandboxPolicy).toMatchObject({
      type: "workspaceWrite",
      writableRoots: [await validateCodexWorkspaceDir(workspace, data)],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("forwards user-declared model_providers env_key while blocking Zora internal secrets", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-sandbox-relay-"));
  const data = join(root, "data");
  const codexHome = join(root, "codex-home");
  try {
    await Promise.all([data, codexHome].map((path) => mkdir(path)));
    await writeFile(
      join(codexHome, "config.toml"),
      [
        '# env_key = "COMMENTED_KEY"',
        'env_key = "TOP_LEVEL_IGNORED"',
        "[mcp_servers.demo]",
        'env_key = "MCP_IGNORED"',
        "[model_providers.my_relay]",
        'name = "My Relay"',
        'base_url = "https://relay.example.test/v1"',
        'env_key = "MY_RELAY_API_KEY"',
        "[model_providers.my_relay.http_headers]",
        'env_key = "SUBTABLE_IGNORED"',
        '[model_providers."quoted.relay"]',
        "env_key = 'QUOTED_RELAY_TOKEN'",
        "[model_providers.evil_zora]",
        'env_key = "ZORA_PROVIDER_OPENAI_API_KEY"',
        "[model_providers.evil_loom]",
        'env_key = "LOOMIC_ADMIN_CLEANUP_TOKEN"',
        "[model_providers.evil_db]",
        'env_key = "DATABASE_URL"',
        "[model_providers.evil_session]",
        'env_key = "SESSION_SECRET"',
        "[model_providers.evil_jwt]",
        'env_key = "JWT_SECRET"',
        "[model_providers.evil_cookie]",
        'env_key = "COOKIE_SECRET"',
        "[model_providers]",
        'inline_relay = { base_url = "https://inline.test", env_key = "INLINE_RELAY_KEY" }',
      ].join("\n"),
    );

    const parsedKeys = await listUserCodexProviderEnvKeys(codexHome);
    expect(parsedKeys).toEqual(
      expect.arrayContaining([
        "MY_RELAY_API_KEY",
        "QUOTED_RELAY_TOKEN",
        "INLINE_RELAY_KEY",
        "ZORA_PROVIDER_OPENAI_API_KEY",
      ]),
    );
    expect(parsedKeys).not.toEqual(
      expect.arrayContaining([
        "COMMENTED_KEY",
        "TOP_LEVEL_IGNORED",
        "MCP_IGNORED",
        "SUBTABLE_IGNORED",
      ]),
    );

    vi.stubEnv("MY_RELAY_API_KEY", "relay-secret-fixture");
    vi.stubEnv("QUOTED_RELAY_TOKEN", "quoted-secret-fixture");
    vi.stubEnv("INLINE_RELAY_KEY", "inline-secret-fixture");
    vi.stubEnv("UNLISTED_RELAY_KEY", "should-not-leak");
    vi.stubEnv("ZORA_PROVIDER_OPENAI_API_KEY", "zora-internal-secret");
    vi.stubEnv("LOOMIC_ADMIN_CLEANUP_TOKEN", "loom-internal-secret");
    vi.stubEnv("DATABASE_URL", "postgres://secret");
    vi.stubEnv("SESSION_SECRET", "session-secret");
    vi.stubEnv("JWT_SECRET", "jwt-secret");
    vi.stubEnv("COOKIE_SECRET", "cookie-secret");

    const spec = await buildCodexSpawnSpec(
      {
        enabled: true,
        permissionMode: "inherit",
        defaultReasoningEffort: "default",
      },
      data,
      undefined,
      codexHome,
    );
    try {
      expect(spec.env.MY_RELAY_API_KEY).toBe("relay-secret-fixture");
      expect(spec.env.QUOTED_RELAY_TOKEN).toBe("quoted-secret-fixture");
      expect(spec.env.INLINE_RELAY_KEY).toBe("inline-secret-fixture");
      expect(spec.env.UNLISTED_RELAY_KEY).toBeUndefined();
      expect(spec.env.ZORA_PROVIDER_OPENAI_API_KEY).toBeUndefined();
      expect(spec.env.LOOMIC_ADMIN_CLEANUP_TOKEN).toBeUndefined();
      expect(spec.env.DATABASE_URL).toBeUndefined();
      expect(spec.env.SESSION_SECRET).toBeUndefined();
      expect(spec.env.JWT_SECRET).toBeUndefined();
      expect(spec.env.COOKIE_SECRET).toBeUndefined();
    } finally {
      await spec.cleanup();
    }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it("tests Codex connectivity with safe spawn permissions even when configured for a workspace", async () => {
  const build = vi
    .spyOn(sandbox, "buildCodexSpawnSpec")
    .mockRejectedValueOnce(new Error("Stop before spawning the CLI"));
  const dataRoot = join(tmpdir(), "codex-probe-fixture");
  const probe = createCodexProbe(dataRoot, new CodexRateLimits());
  const config = {
    binaryPath: process.execPath,
    enabled: true,
    defaultReasoningEffort: "default" as const,
    permissionMode: "workspace" as const,
  };
  try {
    await expect(probe.testConnection(config)).resolves.toMatchObject({
      ok: false,
    });
    expect(build).toHaveBeenCalledWith(config, dataRoot, undefined, undefined, {
      effectivePermissionMode: "safe",
    });
  } finally {
    build.mockRestore();
    await probe.dispose();
  }
});

it("reads managed-account rate limits with the managed Codex home", async () => {
  const dataRoot = join(tmpdir(), "codex-managed-rate-limits");
  const managedHome = join(dataRoot, "managed-account");
  const build = vi
    .spyOn(sandbox, "buildCodexSpawnSpec")
    .mockRejectedValueOnce(new Error("Stop before spawning the CLI"));
  const probe = createCodexProbe(dataRoot, new CodexRateLimits());
  const config = {
    binaryPath: process.execPath,
    enabled: true,
    defaultReasoningEffort: "default" as const,
    activeAccountId: "acc_managed",
    managedHome,
  };
  try {
    await expect(probe.readRateLimits(config, true)).rejects.toThrow(
      "Stop before spawning the CLI",
    );
    expect(build).toHaveBeenCalledWith(
      config,
      dataRoot,
      undefined,
      managedHome,
      { effectivePermissionMode: "safe" },
    );
  } finally {
    build.mockRestore();
    await probe.dispose();
  }
});

it("probes a managed account with its isolated Codex home", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-managed-probe-"));
  const managedHome = join(root, "account-home");
  const build = vi
    .spyOn(sandbox, "buildCodexSpawnSpec")
    .mockRejectedValueOnce(new Error("Stop before spawning the CLI"));
  const probe = createCodexProbe(root, new CodexRateLimits());
  const config = {
    binaryPath: process.execPath,
    enabled: true,
    defaultReasoningEffort: "default" as const,
  };
  try {
    await probe.probe({ ...config, managedHome }, true);
    expect(build).toHaveBeenCalledWith(
      { ...config, managedHome },
      root,
      undefined,
      managedHome,
      { effectivePermissionMode: "safe" },
    );
  } finally {
    build.mockRestore();
    await probe.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  [[], "zora_canvas"],
  [["zora_canvas"], "zora_canvas_2"],
  [["zora_canvas", "zora_canvas_2"], "zora_canvas_3"],
] as const)(
  "attaches Canvas alongside reserved configuration keys %j",
  async (names, expected) => {
    const root = await mkdtemp(join(tmpdir(), "codex-mcp-collision-"));
    try {
      await writeFile(
        join(root, "config.toml"),
        names
          .map((name) => `[mcp_servers.${name}]\ncommand="/usr/bin/false"\n`)
          .join("\n"),
      );
      const spec = await buildCodexSpawnSpec(
        { enabled: true, defaultReasoningEffort: "default" },
        root,
        { url: "http://127.0.0.1:9999/mcp", token: "fixture" },
        root,
      );
      expect(spec.canvasServerName).toBe(expected);
      expect(spec.args).toContain(`mcp_servers.${expected}.enabled=true`);
      expect(spec.args).toContain(
        `mcp_servers.${expected}.url="http://127.0.0.1:9999/mcp"`,
      );
      if (names.length)
        expect(spec.args).toContain(
          `mcp_servers={${names.map((name) => `"${name}"={enabled=false}`).join(",")}}`,
        );
      await spec.cleanup();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("probes all 5, 6 and 7 levels in advertised order with the real model defaults", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-efforts-"));
  const probe = createCodexProbe(root, new CodexRateLimits());
  const efforts = [
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultra",
    "persistent",
  ];
  const cases = [
    { efforts: efforts.slice(0, 5), defaultEffort: "medium" },
    { efforts: efforts.slice(0, 6), defaultEffort: "low" },
    { efforts, defaultEffort: "low" },
    { efforts: ["ultra", "Future_Level"], defaultEffort: "default" },
  ];
  try {
    const models = cases.map(({ efforts, defaultEffort }, index) => ({
      id: String(index),
      displayName: String(index),
      defaultReasoningEffort: defaultEffort,
      supportedReasoningEfforts: [...efforts, efforts[0], "bad value"].map(
        (reasoningEffort) => ({ reasoningEffort }),
      ),
    }));
    const binaryPath = await writeMockCodex(
      root,
      `
      if (request.method === "initialize") reply({});
      if (request.method === "account/read") reply({ account: {} });
      if (request.method === "account/rateLimits/read") reply({});
      if (request.method === "model/list") reply({ data: ${JSON.stringify(models)} });
    `,
    );
    const result = await probe.probe({
      enabled: true,
      defaultReasoningEffort: "default",
      binaryPath,
    });
    expect(result.models.map(({ thinking }) => thinking)).toEqual(
      cases.map((item) => ({ supported: true, mode: "levels", ...item })),
    );
  } finally {
    await probe.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("caps model pages at 20 and stops repeated cursors", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-page-cap-"));
  const probe = createCodexProbe(root, new CodexRateLimits());
  try {
    const binaryPath = await writeMockCodex(
      root,
      `
      if (request.method === "initialize") reply({});
      if (request.method === "account/read") reply({ account: {} });
      if (request.method === "account/rateLimits/read") reply({});
      if (request.method === "model/list") reply({ data: [{ id: request.params.cursor ?? "first", displayName: "model" }], nextCursor: request.params.cursor === "repeat" ? "repeat" : "repeat" });
    `,
    );
    const result = await probe.probe(
      { binaryPath, enabled: true, defaultReasoningEffort: "default" },
      true,
    );
    expect(result.models.length).toBe(2);
  } finally {
    await probe.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("requests 100 models per page and caps unique pages at 20", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-page-limit-"));
  const probe = createCodexProbe(root, new CodexRateLimits());
  const countPath = join(root, "pages");
  try {
    const binaryPath = await writeMockCodex(
      root,
      `
      const fs = require("node:fs");
      if (request.method === "initialize") reply({});
      if (request.method === "account/read") reply({ account: {} });
      if (request.method === "account/rateLimits/read") reply({});
      if (request.method === "model/list") {
        if (request.params.limit !== 100) process.exit(8);
        fs.appendFileSync(${JSON.stringify(countPath)}, "x");
        const page = Number(request.params.cursor ?? 0);
        reply({ data: [{ id: String(page), displayName: String(page) }], nextCursor: String(page + 1) });
      }
    `,
    );
    const result = await probe.probe(
      { binaryPath, enabled: true, defaultReasoningEffort: "default" },
      true,
    );
    expect((await readFile(countPath, "utf8")).length).toBe(20);
    expect(result.models).toHaveLength(20);
  } finally {
    await probe.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("fingerprints auth metadata without reading credential contents", async () => {
  const root = await mkdtemp(join(tmpdir(), "codex-stat-only-"));
  const home = join(root, "home");
  await mkdir(home);
  await writeFile(
    join(home, "auth.json"),
    JSON.stringify({ access_token: "never-read" }),
  );
  await writeFile(join(home, "catalog.json"), "{}");
  await writeFile(
    join(home, "config.toml"),
    `model_catalog_json = "catalog.json"\n`,
  );
  const fingerprintPaths: string[][] = [];
  const probe = createCodexProbe(
    root,
    new CodexRateLimits(),
    (paths, signal) => {
      fingerprintPaths.push([...paths]);
      return readCredentialPathsFingerprint(paths, signal);
    },
  );
  try {
    const binaryPath = await writeMockCodex(
      root,
      `
      if (request.method === "initialize") reply({});
      if (request.method === "account/read") reply({ account: {} });
      if (request.method === "account/rateLimits/read") reply({});
      if (request.method === "model/list") reply({ data: [] });
    `,
    );
    await probe.probe(
      {
        binaryPath,
        enabled: true,
        defaultReasoningEffort: "default",
        managedHome: home,
      },
      true,
    );
    expect(fingerprintPaths.flat()).toContain(join(home, "auth.json"));
    expect(fingerprintPaths.flat()).toContain(
      await realpath(join(home, "catalog.json")),
    );
    expect(fingerprintPaths.flat()).not.toContain("never-read");
  } finally {
    await probe.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
