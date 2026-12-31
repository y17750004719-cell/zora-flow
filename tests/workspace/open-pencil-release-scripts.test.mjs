import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { trustedAssetUrl } from "../../integrations/open-pencil/scripts/install-bundle.mjs";

const integration = fileURLToPath(
  new URL("../../integrations/open-pencil/", import.meta.url),
);
const files = {
  "index.html": "<main>Fixture</main>",
  LICENSE: "Fixture license",
  "NotoSansSC-VF.ttf": "Fixture font",
  "NotoSansSC-OFL.txt": "Fixture font license",
  ".vite/manifest.json": "{}",
  "assets/module.js": "export {};",
};
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fingerprint = (bytes) => ({
  bytes: Buffer.byteLength(bytes),
  sha256: sha256(bytes),
});
const isolatedEnv = {
  ...process.env,
  ZORA_OPEN_PENCIL_DIR: "",
  ZORA_SKIP_OPEN_PENCIL_AUTO_INSTALL: "",
  HTTPS_PROXY: "http://127.0.0.1:1",
  NO_PROXY: "",
};

function run(script, ...args) {
  const result = spawnSync(
    process.execPath,
    [join(integration, "scripts", script), ...args],
    { encoding: "utf8", env: isolatedEnv, timeout: 12_000 },
  );
  assert.ifError(result.error);
  return result;
}

function passes(result, expected) {
  assert.equal(result.status, 0, result.stderr + result.stdout);
  if (expected) assert.match(result.stdout, expected);
  return result;
}

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), "open-pencil 中文 空间-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const source = join(folder, "源 包");
  const target = join(folder, "安装 目录");
  const output = join(folder, "发布 产物");
  mkdirSync(join(source, "patches"), { recursive: true });
  mkdirSync(target);
  for (const [key, text] of Object.entries(files)) {
    const path = join(source, "dist", key);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const manifest = {
    tag: "v0.19.0",
    embedVersion: "0.19.0",
    commit: "ab".repeat(20),
    files: Object.fromEntries(
      Object.entries(files).map(([key, value]) => [key, fingerprint(value)]),
    ),
    patch: fingerprint("noto fixture"),
    welcomePatch: fingerprint("welcome fixture"),
  };
  writeFileSync(join(source, "version.json"), JSON.stringify(manifest));
  writeFileSync(
    join(source, "patches/noto-sans-sc-offline.patch"),
    "noto fixture",
  );
  writeFileSync(
    join(source, "patches/disable-welcome-dialog.patch"),
    "welcome fixture",
  );
  const packed = passes(
    run(
      "pack-release.mjs",
      "--source",
      source,
      "--out-dir",
      output,
      "--write-release-json",
    ),
  );
  const release = JSON.parse(
    readFileSync(join(source, "release.json"), "utf8"),
  );
  cpSync(join(source, "patches"), join(target, "patches"), { recursive: true });
  cpSync(join(source, "version.json"), join(target, "version.json"));
  cpSync(join(source, "release.json"), join(target, "release.json"));
  return {
    packed,
    source,
    target,
    output,
    release,
    folder,
    archive: join(output, release.asset),
  };
}

test("packs a deterministic manifest-only ZIP and installs it offline in a Chinese path with spaces", (t) => {
  const { source, target, output, packed, release, archive } = fixture(t);
  assert.equal(packed.stdout.match(/verified 6 files/g).length, 2);
  assert.deepEqual(readdirSync(output).sort(), [
    release.asset,
    `${release.asset}.sha256`,
  ]);
  const zip = readFileSync(archive);
  assert.equal(release.archiveBytes, zip.length);
  assert.equal(release.archiveSha256, sha256(zip));
  assert.equal(
    readFileSync(`${archive}.sha256`, "utf8"),
    `${sha256(zip)}  ${release.asset}\n`,
  );

  passes(run("pack-release.mjs", "--source", source, "--out", output));
  assert.deepEqual(readFileSync(archive), zip);
  passes(
    run("install-bundle.mjs", "--", "--target", target, "--file", archive),
    /bundle installed/,
  );
  passes(run("verify-bundle.mjs", target), /verified 6 files/);
  assert.equal(
    readFileSync(join(target, "dist/.vite/manifest.json"), "utf8"),
    "{}",
  );
  const index = join(target, "dist/index.html");
  const first = statSync(index).mtimeMs;
  passes(
    run("install-bundle.mjs", "--target", target, "--file", archive),
    /already installed/,
  );
  assert.equal(statSync(index).mtimeMs, first);
  assert.deepEqual(readdirSync(target).sort(), [
    "dist",
    "patches",
    "release.json",
    "version.json",
  ]);
});

test("auto mode skips an override, an opt-out, and a placeholder digest", (t) => {
  const { target, release } = fixture(t);
  const envPath = join(target, ".env.local");
  for (const [line, reason] of [
    [
      'export ZORA_OPEN_PENCIL_DIR = "中文 bundle #1"\n',
      /ZORA_OPEN_PENCIL_DIR is set/,
    ],
    [
      "ZORA_SKIP_OPEN_PENCIL_AUTO_INSTALL='1'\n",
      /ZORA_SKIP_OPEN_PENCIL_AUTO_INSTALL=1/,
    ],
  ]) {
    writeFileSync(envPath, line);
    passes(run("install-bundle.mjs", "--target", target, "--auto"), reason);
    assert.equal(
      run("install-bundle.mjs", "--target", target, "--check-auto").status,
      1,
    );
  }
  rmSync(envPath);
  writeFileSync(
    join(target, "release.json"),
    JSON.stringify({ ...release, archiveSha256: "0".repeat(64) }),
  );
  passes(
    run("install-bundle.mjs", "--target", target, "--auto"),
    /no usable archive SHA-256/,
  );
  const manual = run("install-bundle.mjs", "--target", target);
  assert.equal(manual.status, 1);
  assert.match(manual.stderr, /invalid or stale metadata/);
});

test("auto mode reports an unavailable proxy and leaves no partial installation", (t) => {
  const { target } = fixture(t);
  const result = run("install-bundle.mjs", "--target", target, "--auto");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ECONNREFUSED/);
  assert.match(result.stderr, /pnpm open-pencil:install/);
  assert.deepEqual(readdirSync(target).sort(), [
    "patches",
    "release.json",
    "version.json",
  ]);
});

test("rejects corrupt or unsafe archives without replacing an installed bundle", (t) => {
  const { archive, target, release, folder } = fixture(t);
  passes(run("install-bundle.mjs", "--target", target, "--file", archive));
  const original = readFileSync(archive);
  const wrongHash = Buffer.from(original);
  wrongHash[10] ^= 1;
  const cases = [
    ["size", original.subarray(0, -1), /byte count/, false],
    ["sha", wrongHash, /Archive SHA-256/, false],
  ];
  const central = original.readUInt32LE(original.length - 6);
  for (const [name, key, error] of [
    ["traversal", "dist/../xx/manifest.json", /Unsafe ZIP path/],
    ["absolute", "/abc/.vite/manifest.json", /Unsafe ZIP path/],
    ["extra", "dist/.vite/whatever.json", /differs from manifest/],
  ]) {
    const changed = Buffer.from(original);
    assert.equal(Buffer.byteLength(key), original.readUInt16LE(central + 28));
    changed.write(key, central + 46);
    cases.push([name, changed, error, true]);
  }
  const link = Buffer.from(original);
  link.writeUInt32LE(0o120777 * 0x10000, central + 38);
  cases.push(["symlink", link, /Unsupported ZIP entry/, true]);
  const badCrc = Buffer.from(original);
  badCrc.writeUInt32LE(0, central + 16);
  badCrc.writeUInt32LE(0, 14);
  cases.push(["crc", badCrc, /CRC or size mismatch/, true]);

  const badZip = join(folder, "损坏 包.zip");
  for (const [name, bytes, expected, matchDigest] of cases) {
    writeFileSync(badZip, bytes);
    writeFileSync(
      join(target, "release.json"),
      JSON.stringify({
        ...release,
        archiveSha256: matchDigest ? sha256(bytes) : release.archiveSha256,
      }),
    );
    const result = run(
      "install-bundle.mjs",
      "--target",
      target,
      "--file",
      badZip,
      "--force",
    );
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, expected, name);
    passes(run("verify-bundle.mjs", target));
    assert.deepEqual(readdirSync(target).sort(), [
      "dist",
      "patches",
      "release.json",
      "version.json",
    ]);
  }
});

test("allows HTTPS GitHub assets and rejects other redirect destinations", () => {
  for (const host of [
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
  ]) {
    assert.equal(trustedAssetUrl(`https://${host}/asset`).hostname, host);
  }
  assert.equal(
    trustedAssetUrl("/asset", "https://github.com/start").pathname,
    "/asset",
  );
  for (const url of [
    "http://github.com/asset",
    "https://github.com.evil.invalid/asset",
    "https://user@github.com/asset",
    "https://github.com:8443/asset",
    "//evil.invalid/asset",
  ]) {
    assert.throws(
      () => trustedAssetUrl(url, "https://github.com/start"),
      /Untrusted GitHub Release/,
    );
  }
});
