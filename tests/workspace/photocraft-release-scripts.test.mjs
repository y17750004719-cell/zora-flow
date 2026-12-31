import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = new URL("../../integrations/photocraft/", import.meta.url);
const install = new URL("scripts/install-bundle.mjs", root).pathname;
const verify = new URL("scripts/verify-bundle.mjs", root).pathname;
const node = (script, args) =>
  execFileSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    stdio: "pipe",
  });

test("unconfigured, disabled, overridden and installed PhotoCraft all skip auto-install", async () => {
  const target = await mkdtemp(join(tmpdir(), "PhotoCraft 中文 "));
  try {
    const check = () => node(install, ["--check-auto", "--target", target]);
    assert.throws(check, { status: 1 });
    await copyFile(new URL("release.json", root), join(target, "release.json"));
    check();
    await writeFile(
      join(target, ".env.local"),
      "ZORA_SKIP_PHOTOCRAFT_AUTO_INSTALL=1\n",
    );
    assert.throws(check, { status: 1 });
    await writeFile(
      join(target, ".env.local"),
      "ZORA_PHOTOCRAFT_DIR=alternative\n",
    );
    assert.throws(check, { status: 1 });
    await writeFile(join(target, ".env.local"), "");
    await mkdir(join(target, "dist"));
    await writeFile(join(target, "dist", "index.html"), "");
    assert.throws(check, { status: 1 });
    assert.throws(() => node(verify, [target]), { status: 1 });
  } finally {
    await rm(target, { force: true, recursive: true });
  }
});

test("Windows adds a background install with ASCII and CRLF", async () => {
  const buffer = await readFile(new URL("../../start.bat", import.meta.url));
  assert.ok(buffer.every((byte) => byte < 128));
  const script = buffer.toString("ascii");
  assert.doesNotMatch(script.replaceAll("\r\n", ""), /[\r\n]/);
  assert.match(
    script,
    /start "Zora PhotoCraft installer" \/b node .*\\photocraft\\scripts\\install-bundle\.mjs --auto/,
  );
});
