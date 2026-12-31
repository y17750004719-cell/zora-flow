import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");

async function verifyFile(path, expected) {
  const bytes = await readFile(path);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length !== expected?.bytes || digest !== expected.sha256) {
    throw new Error(`Checksum mismatch for ${path}`);
  }
  return bytes.length;
}

async function listFiles(directory, prefix = "") {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const key = prefix + entry.name;
    if (entry.isDirectory()) {
      files.push(...(await listFiles(join(directory, entry.name), `${key}/`)));
    } else if (entry.isFile()) {
      files.push(key);
    } else {
      throw new Error(`Unexpected bundle entry ${key}`);
    }
  }
  return files;
}

try {
  const manifest = JSON.parse(
    await readFile(join(root, "version.json"), "utf8"),
  );
  if (
    !/^v\d+\.\d+\.\d+$/.test(manifest.tag) ||
    manifest.embedVersion !== manifest.tag.slice(1) ||
    !/^[a-f0-9]{40}$/.test(manifest.commit)
  ) {
    throw new Error("Invalid OpenPencil version metadata");
  }
  for (const key of [
    "index.html",
    "LICENSE",
    "NotoSansSC-VF.ttf",
    "NotoSansSC-OFL.txt",
  ]) {
    if (!Object.hasOwn(manifest.files, key))
      throw new Error(`Missing manifest entry ${key}`);
  }
  await verifyFile(
    join(root, "patches", "noto-sans-sc-offline.patch"),
    manifest.patch,
  );
  if (manifest.welcomePatch) {
    await verifyFile(
      join(root, "patches", "disable-welcome-dialog.patch"),
      manifest.welcomePatch,
    );
  }
  const files = await listFiles(dist);
  if (files.length !== Object.keys(manifest.files).length) {
    throw new Error("Bundle file count differs from manifest");
  }
  let bytes = 0;
  for (const key of files)
    bytes += await verifyFile(join(dist, key), manifest.files[key]);
  console.log(
    `OpenPencil ${manifest.tag}: verified ${files.length} files / ${bytes} bytes`,
  );
} catch (error) {
  console.error("OpenPencil bundle verification failed", error.message);
  process.exitCode = 1;
}
