import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const fixed = {
  providerId: "deepseek",
  connectionId: "deepseek-official",
  protocol: "responses",
  baseUrl: "https://example.test/v1",
  capabilities: ["chat"],
  models: ["deepseek-flash"],
  enabled: true,
};
const uuid = {
  ...fixed,
  providerId: "change2pro",
  connectionId: "conn-c0667348-3786-4abf-9b38-8f4f74633dd6",
  models: ["gpt-6.1-sol"],
};
const image = {
  ...uuid,
  protocol: "openai-image",
  capabilities: ["image"],
  models: ["gpt-image-2.6-flare"],
};
const key = (connection: typeof fixed) =>
  `LOOMIC_PROVIDER_${connection.providerId}_${connection.connectionId}_API_KEY`
    .toUpperCase()
    .replaceAll("-", "_");
const route = (connection: typeof fixed) =>
  `${connection.providerId}/${connection.connectionId}:${connection.models[0]}`;

it.each([
  ["UUID", uuid, route(uuid), true, 0],
  ["fixed", fixed, route(fixed), true, 0],
  ["auto", uuid, "", true, 0],
  ["bare", uuid, "gpt-6.1-sol", true, 0],
  ["missing runtime credential", uuid, route(uuid), false, 1],
  ["only image credentials", image, "", true, 1],
  ["retired alias", uuid, "change2pro/responses:gpt-6.1-sol", true, 1],
] as const)(
  "checks the %s route without writing runtime files",
  async (_name, connection, agentModel, keyOnDisk, status) => {
    const directory = await mkdtemp(join(tmpdir(), "zora-provider-preflight-"));
    try {
      const config = join(directory, "provider_connections.json");
      const secrets = join(directory, ".env");
      await writeFile(config, JSON.stringify([connection]));
      await writeFile(
        secrets,
        keyOnDisk ? `${key(connection)}="fixture#key"\n` : "",
      );
      const before = await stat(secrets);
      // With a persisted catalog, the process environment is not a runtime key fallback.
      const checked = spawnSync(
        process.execPath,
        ["--import", "tsx", "scripts/check-agent-provider.ts"],
        {
          env: {
            LOOMIC_DATA_ROOT: directory,
            LOOMIC_AGENT_MODEL: agentModel,
            [key(connection)]: "startup-fixture",
          },
          encoding: "utf-8",
        },
      );
      expect(checked.status).toBe(status);
      expect(checked.stdout + checked.stderr).not.toContain("fixture#key");
      expect((await stat(secrets)).ctimeMs).toBe(before.ctimeMs);
      expect((await readdir(directory)).sort()).toEqual([
        ".env",
        "provider_connections.json",
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("preserves env-only Change2Pro bootstrap", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zora-provider-bootstrap-"));
  try {
    const source = {
      LOOMIC_PROVIDER_CHANGE2PRO_ENABLED: "true",
      LOOMIC_PROVIDER_CHANGE2PRO_BASE_URL: "https://example.test/v1",
      LOOMIC_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_API_KEY: "fixture-key",
      LOOMIC_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_MODELS: "gpt-6-sol",
      LOOMIC_AGENT_MODEL: "change2pro/responses:gpt-6-sol",
    };
    const checked = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/check-agent-provider.ts"],
      {
        env: { ...source, LOOMIC_DATA_ROOT: directory },
        encoding: "utf-8",
      },
    );
    expect(checked.status).toBe(0);
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
