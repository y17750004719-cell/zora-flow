import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");

async function* listFiles(directory, prefix = "") {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const key = prefix + entry.name;
    if (entry.isDirectory())
      yield* listFiles(join(directory, entry.name), `${key}/`);
    else if (entry.isFile()) yield key;
    else throw new Error(`Unexpected bundle entry ${key}`);
  }
}

try {
  const manifest = JSON.parse(
    await readFile(join(root, "version.json"), "utf8"),
  );
  if (manifest.tag !== "v0.20.2" || !/^[a-f0-9]{40}$/.test(manifest.commit))
    throw new Error("Invalid PhotoCraft version metadata");
  for (const key of [
    "index.html",
    "host.js",
    "engine/photocraft_web_bg.wasm",
    "fonts/NotoSansSC.ttf",
    "fonts/OFL.txt",
    "LICENSE-ATELIER",
    "LICENSE-MIT",
    "LICENSE-APACHE",
    "NOTICE",
    "ATTRIBUTION.md",
  ]) {
    if (!Object.hasOwn(manifest.files, key))
      throw new Error(`Missing manifest entry ${key}`);
  }
  let count = 0;
  let bytes = 0;
  for await (const key of listFiles(dist)) {
    const data = await readFile(join(dist, key));
    const expected = manifest.files[key];
    if (
      data.length !== expected?.bytes ||
      createHash("sha256").update(data).digest("hex") !== expected.sha256
    )
      throw new Error(`Checksum mismatch for ${key}`);
    count++;
    bytes += data.length;
  }
  if (count !== Object.keys(manifest.files).length)
    throw new Error("Bundle file count differs from manifest");
  console.log(
    `PhotoCraft ${manifest.tag}: verified ${count} files / ${bytes} bytes`,
  );
} catch (error) {
  console.error("PhotoCraft bundle verification failed", error.message);
  process.exitCode = 1;
}
