import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import * as tar from "tar";
import unbzip2 from "unbzip2-stream";
import * as yauzl from "yauzl";

const MAX_UNPACKED = 512 * 1024 * 1024;
const MAX_ENTRIES = 20_000;

function checkedPath(path: string): string {
  const name = path.replace(/^\.\//, "").replace(/\/$/, "");
  if (
    !name ||
    name.length > 1024 ||
    isAbsolute(name) ||
    /[\\:]/.test(name) ||
    [...name].some(
      (character) =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    name.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Unsafe archive path");
  return name;
}
function destination(root: string, name: string): string {
  const path = join(root, checkedPath(name));
  const rel = relative(root, path);
  if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
    throw new Error("Unsafe archive path");
  return path;
}
function budget() {
  let entries = 0;
  let bytes = 0;
  const names = new Set<string>();
  return (name: string, size: number) => {
    const path = checkedPath(name).toLowerCase();
    bytes += size;
    if (
      names.has(path) ||
      ++entries > MAX_ENTRIES ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      bytes > MAX_UNPACKED
    )
      throw new Error("Invalid or oversized archive");
    names.add(path);
  };
}
async function unzip(path: string, output: string) {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.open(
      path,
      { lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
      (error, result) =>
        error || !result
          ? reject(error ?? new Error("Invalid zip"))
          : resolve(result),
    ),
  );
  const record = budget();
  await new Promise<void>((resolve, reject) => {
    let failed = false;
    const fail = (error: unknown) => {
      if (!failed) {
        failed = true;
        zip.close();
        reject(error);
      }
    };
    zip.on("error", fail);
    zip.on("end", () => {
      if (!failed) resolve();
    });
    zip.on("entry", (entry: yauzl.Entry) => {
      void (async () => {
        const isDir = entry.fileName.endsWith("/");
        const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
        const kind = mode & 0xf000;
        if (kind && kind !== (isDir ? 0x4000 : 0x8000))
          throw new Error("Archive links and special files are forbidden");
        record(entry.fileName, entry.uncompressedSize);
        const target = destination(output, entry.fileName);
        if (isDir) await mkdir(target, { recursive: true, mode: 0o700 });
        else {
          await mkdir(dirname(target), { recursive: true, mode: 0o700 });
          const stream = await new Promise<NodeJS.ReadableStream>(
            (resolveStream, rejectStream) =>
              zip.openReadStream(entry, (error, result) =>
                error || !result
                  ? rejectStream(error ?? new Error("Invalid zip entry"))
                  : resolveStream(result),
              ),
          );
          await pipeline(
            stream,
            createWriteStream(target, {
              flags: "wx",
              mode: mode & 0o111 ? 0o700 : 0o600,
            }),
          );
        }
        zip.readEntry();
      })().catch(fail);
    });
    zip.readEntry();
  });
}

async function untar(path: string, output: string, extension: "gz" | "bz2") {
  const plain = `${path}.tar`;
  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      done(
        size > MAX_UNPACKED
          ? new Error("Archive expansion limit exceeded")
          : null,
        chunk,
      );
    },
  });
  try {
    await pipeline(
      createReadStream(path),
      extension === "gz" ? createGunzip() : unbzip2(),
      limit,
      createWriteStream(plain, { flags: "wx", mode: 0o600 }),
    );
    const record = budget();
    let failure: Error | undefined;
    await tar.list({
      file: plain,
      strict: true,
      onReadEntry(entry) {
        try {
          if (entry.path === "." || entry.path === "./") {
            entry.resume();
            return;
          }
          if (entry.type !== "File" && entry.type !== "Directory")
            throw new Error("Archive links and special files are forbidden");
          record(entry.path, entry.size);
          destination(output, entry.path);
        } catch (error) {
          failure ??=
            error instanceof Error ? error : new Error("Invalid archive");
        }
        entry.resume();
      },
    });
    if (failure) throw failure;
    await tar.extract({
      file: plain,
      cwd: output,
      strict: true,
      preservePaths: false,
      preserveOwner: false,
      noMtime: true,
      filter: (_path, entry) =>
        "type" in entry &&
        (entry.type === "File" || entry.type === "Directory"),
    });
  } finally {
    await rm(plain, { force: true });
  }
}
export async function extractDistribution(
  archive: string,
  url: string,
  output: string,
  cmd: string,
) {
  if (
    cmd.split("/").some((part) => !part || part === "." || part === "..") ||
    /[\\:]/.test(cmd) ||
    isAbsolute(cmd)
  )
    throw new Error("Unsafe executable path");
  const path = new URL(url).pathname.toLowerCase();
  await mkdir(output, { recursive: true, mode: 0o700 });
  if (path.endsWith(".zip")) await unzip(archive, output);
  else if (path.endsWith(".tar.gz") || path.endsWith(".tgz"))
    await untar(archive, output, "gz");
  else if (path.endsWith(".tar.bz2") || path.endsWith(".tbz2"))
    await untar(archive, output, "bz2");
  else {
    const target = destination(output, cmd);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await pipeline(
      createReadStream(archive),
      createWriteStream(target, { flags: "wx", mode: 0o700 }),
    );
  }
  const target = destination(output, cmd);
  const info = await lstat(target);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    !(await realpath(target)).startsWith(`${await realpath(output)}${sep}`)
  )
    throw new Error("Invalid executable path");
  await chmod(target, 0o700);
  return target;
}
