import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { buildChildArgs } from "../../scripts/dev-server.mjs";

test("dev server can disable watch and limits development watch paths", async () => {
  assert.deepEqual(buildChildArgs("server", { LOOMIC_NO_WATCH: "1" }), [
    "--env-file=../../.env.local",
    "--import",
    "tsx",
    "src/server.ts",
  ]);
  assert.deepEqual(buildChildArgs("worker", { LOOMIC_WATCH: "0" }), [
    "--env-file=../../.env.local",
    "--import",
    "tsx",
    "src/worker.ts",
  ]);
  const watched = buildChildArgs("server", {});
  assert.ok(watched.includes("--watch"));
  assert.deepEqual(
    watched.filter((arg) => arg.startsWith("--watch-path=")),
    [
      "--watch-path=./src",
      "--watch-path=../../packages/shared/dist",
      "--watch-path=../../addons",
    ],
  );
  assert.ok(!watched.some((arg) => /data|logs|node_modules/.test(arg)));

  const [bat, command, stop] = await Promise.all([
    readFile(new URL("../../start.bat", import.meta.url), "utf8"),
    readFile(new URL("../../start.command", import.meta.url), "utf8"),
    readFile(new URL("../../stop.command", import.meta.url), "utf8"),
  ]);
  const turbo = JSON.parse(
    await readFile(new URL("../../turbo.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(turbo.tasks.dev.passThroughEnv, [
    "ZORA_NO_WATCH",
    "ZORA_WATCH",
    "LOOMIC_NO_WATCH",
    "LOOMIC_WATCH",
  ]);
  assert.match(bat, /if not defined ZORA_NO_WATCH set "ZORA_NO_WATCH=1"/);
  assert.match(
    command,
    /export ZORA_NO_WATCH="\$\{ZORA_NO_WATCH:-\$\{LOOMIC_NO_WATCH:-1\}\}"/,
  );
  for (const script of [command, stop]) {
    assert.match(
      script,
      /source "\$ROOT_DIR\/scripts\/mac-launcher-processes\.sh"/,
    );
    assert.match(script, /zora_stop_ports /);
  }
});
