import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const UTF8 = 0x0800;
const ZIP_VERSION = 20;
const DOS_DATE = 0x21; // 1980-01-01
const REGULAR_FILE = 0o100644 * 0x10000;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const verifier = fileURLToPath(new URL("verify-bundle.mjs", import.meta.url));
export const integrationDir = dirname(dirname(verifier));

export async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

export function verifyBundle(directory) {
  return execFileSync(process.execPath, [verifier, directory], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export async function copyManifest(source, destination) {
  await cp(join(source, "version.json"), join(destination, "version.json"));
  await cp(join(source, "patches"), join(destination, "patches"), {
    recursive: true,
  });
}

export async function packZip(source, files) {
  const entries = Object.keys(files).sort();
  if (entries.length >= 0xffff) throw new Error("Too many ZIP entries");
  const locals = [];
  const directory = [];
  let offset = 0;
  let directoryBytes = 0;

  for (const key of entries) {
    const name = Buffer.from(`dist/${key}`);
    const bytes = await readFile(join(source, "dist", key));
    const compressed = deflateRawSync(bytes, { level: 9 });
    const fields = Buffer.alloc(22);
    fields.writeUInt16LE(ZIP_VERSION, 0);
    fields.writeUInt16LE(UTF8, 2);
    fields.writeUInt16LE(8, 4); // Deflate
    fields.writeUInt16LE(DOS_DATE, 8);
    fields.writeUInt32LE(crc32(bytes), 10);
    fields.writeUInt32LE(compressed.length, 14);
    fields.writeUInt32LE(bytes.length, 18);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL);
    fields.copy(local, 4);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL);
    central.writeUInt16LE((3 << 8) | ZIP_VERSION, 4); // Unix attributes
    fields.copy(central, 6);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(REGULAR_FILE, 38);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
    directoryBytes += central.length + name.length;
  }

  const end = Buffer.alloc(22);
  end.writeUInt32LE(END);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryBytes, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...directory, end]);
}

function bundleKey(name) {
  const key = name.slice("dist/".length);
  if (
    !name.startsWith("dist/") ||
    key.split("/").some((part) => {
      return (
        !part ||
        /[. ]$/.test(part) ||
        /[<>:"\\|?*\p{Cc}]/u.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)
      );
    })
  ) {
    throw new Error(`Unsafe ZIP path: ${JSON.stringify(name)}`);
  }
  return key;
}

function inspectZip(zip, files) {
  // Only single-disk ZIP32 with explicit sizes and UTF-8 file entries is supported.
  const end = zip.length - 22;
  if (
    end < 0 ||
    zip.readUInt32LE(end) !== END ||
    zip.readUInt32LE(end + 4) !== 0 ||
    zip.readUInt16LE(end + 20) !== 0
  ) {
    throw new Error("Invalid ZIP end record");
  }
  const count = zip.readUInt16LE(end + 10);
  const start = zip.readUInt32LE(end + 16);
  if (
    count !== Object.keys(files).length ||
    count !== zip.readUInt16LE(end + 8) ||
    start + zip.readUInt32LE(end + 12) !== end
  ) {
    throw new Error("ZIP directory differs from manifest");
  }

  const entries = [];
  const paths = new Map();
  let nextLocal = 0;
  let cursor = start;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || zip.readUInt32LE(cursor) !== CENTRAL) {
      throw new Error("Invalid ZIP directory entry");
    }
    const flags = zip.readUInt16LE(cursor + 8);
    const method = zip.readUInt16LE(cursor + 10);
    const crc = zip.readUInt32LE(cursor + 16);
    const compressed = zip.readUInt32LE(cursor + 20);
    const bytes = zip.readUInt32LE(cursor + 24);
    const length = zip.readUInt16LE(cursor + 28);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + length;
    const kind = (zip.readUInt32LE(cursor + 38) >>> 16) & 0o170000;
    const local = zip.readUInt32LE(cursor + 42);
    if (
      nameEnd > end ||
      flags !== UTF8 ||
      ![0, 8].includes(method) ||
      zip.readUInt32LE(cursor + 30) !== 0 ||
      zip.readUInt16LE(cursor + 34) !== 0 ||
      (zip[cursor + 38] & 0x10) !== 0 ||
      (kind !== 0 && kind !== 0o100000)
    ) {
      throw new Error(
        "Unsupported ZIP entry (including links and directories)",
      );
    }

    const name = zip.subarray(nameStart, nameEnd);
    const key = bundleKey(decoder.decode(name));
    // Check every prefix for case/normalization aliases and file/directory collisions.
    const parts = key.split("/");
    for (let depth = 1; depth <= parts.length; depth++) {
      const prefix = parts.slice(0, depth).join("/");
      const folded = prefix.normalize("NFC").toLowerCase();
      const previous = paths.get(folded);
      const directory = depth < parts.length;
      if (
        previous &&
        (previous.prefix !== prefix || !directory || !previous.directory)
      ) {
        throw new Error(`Duplicate or colliding ZIP path: ${key}`);
      }
      paths.set(folded, { prefix, directory });
    }
    if (!Object.hasOwn(files, key) || files[key].bytes !== bytes) {
      throw new Error(`ZIP entry differs from manifest: ${key}`);
    }

    const data = local + 30 + length;
    const dataEnd = data + compressed;
    if (
      local !== nextLocal ||
      dataEnd > start ||
      zip.readUInt32LE(local) !== LOCAL ||
      !zip
        .subarray(local + 4, local + 26)
        .equals(zip.subarray(cursor + 6, cursor + 28)) ||
      zip.readUInt16LE(local + 26) !== length ||
      zip.readUInt16LE(local + 28) !== 0 ||
      !zip.subarray(local + 30, data).equals(name) ||
      (method === 0 && compressed !== bytes)
    ) {
      throw new Error(`Invalid ZIP local entry: ${key}`);
    }

    entries.push({ key, crc, bytes, method, data, dataEnd });
    nextLocal = dataEnd;
    cursor = nameEnd;
  }
  if (cursor !== end || nextLocal !== start) {
    throw new Error("Unexpected ZIP data outside entries");
  }
  return entries;
}

export async function extractZip(zip, destination, files) {
  for (const entry of inspectZip(zip, files)) {
    const compressed = zip.subarray(entry.data, entry.dataEnd);
    const bytes =
      entry.method === 8
        ? inflateRawSync(compressed, {
            maxOutputLength: Math.max(1, entry.bytes),
          })
        : compressed;
    if (bytes.length !== entry.bytes || crc32(bytes) !== entry.crc) {
      throw new Error(`ZIP CRC or size mismatch: ${entry.key}`);
    }
    const path = join(destination, "dist", entry.key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { flag: "wx" });
  }
}
