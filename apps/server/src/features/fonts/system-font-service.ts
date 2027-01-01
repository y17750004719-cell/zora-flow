import { createHash } from "node:crypto";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join, parse, sep } from "node:path";
import {
  type FontFileReader,
  type InstalledFace,
  type SfntFace,
  chooseInstalledFace,
  describeInstalledFace,
  hasDrawableOutlines,
  headReader,
  installedPostScriptFace,
  loadInstalledFace,
  readSfntFaces,
  readTableSubset,
  standaloneFace,
} from "@open-pencil/core/text";
import { isValidSfntOrTtcHeader } from "@zora/shared";

const MAX_SCAN_DEPTH = 3;
const MAX_SCAN_FILES = 10_000;
export const MAX_SYSTEM_FONT_FILE_BYTES = 128 * 1024 * 1024;
const FONT_EXTENSIONS = new Set([".ttf", ".otf", ".ttc"]);
const SKIPPABLE_FS_ERRORS = new Set([
  "ENOENT",
  "ENOTDIR",
  "ELOOP",
  "EPERM",
  "EACCES",
]);
const pathKey = (path: string) =>
  platform() === "win32" ? path.toLowerCase() : path;
export const normalizeInstalledFontWeight = (weight: number) =>
  Math.min(1000, Math.max(1, Math.round(weight) || 400));
type Query = {
  q?: string | undefined;
  cjkOnly?: boolean | undefined;
  format?: "ttf" | "otf" | "ttc" | undefined;
  refresh?: boolean | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
};

type FontHandle = {
  path: string;
  index: number;
  root: string;
  format: "ttf" | "otf" | "ttc";
  size: number;
};
type IndexedFace = InstalledFace<FontHandle>;

function roots(environment: NodeJS.ProcessEnv): string[] {
  const home = homedir();
  if (platform() === "win32") {
    const windir = environment.WINDIR || "C:\\Windows";
    return [
      join(windir, "Fonts"),
      environment.LOCALAPPDATA &&
        join(environment.LOCALAPPDATA, "Microsoft", "Windows", "Fonts"),
    ].filter((entry): entry is string => !!entry);
  }
  if (platform() === "darwin")
    return [
      "/System/Library/Fonts",
      "/Library/Fonts",
      join(home, "Library/Fonts"),
      ...["Font7", "Font8"].map(
        (font) => `/System/Library/AssetsV2/com_apple_MobileAsset_${font}`,
      ),
    ];
  return [
    "/usr/share/fonts",
    "/usr/local/share/fonts",
    join(home, ".local/share/fonts"),
    join(home, ".fonts"),
  ];
}

function cjkName(value: string) {
  return /[\u2e80-\u9fff\uf900-\ufaff]/u.test(value);
}

async function readWhole(path: string) {
  const handle = await open(path, "r");
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

function bufferReader(bytes: Buffer): FontFileReader {
  return {
    size: bytes.length,
    async read(position, length) {
      if (position < 0 || length < 0 || position + length > bytes.length)
        return null;
      return new Uint8Array(bytes.subarray(position, position + length));
    },
  };
}

function fileReader(path: string, size: number): FontFileReader {
  return {
    size,
    async read(position, length) {
      const handle = await open(path, "r");
      try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, position);
        return bytesRead === length ? new Uint8Array(buffer) : null;
      } finally {
        await handle.close();
      }
    },
  };
}

export class SystemFontService {
  private indexedAt = 0;
  private faces: IndexedFace[] = [];
  private byId = new Map<string, IndexedFace>();
  private loading: Promise<void> | undefined;
  private readonly allowedRoots = new Set<string>();
  private readonly environment: NodeJS.ProcessEnv;
  private readonly rootPaths: readonly string[] | undefined;

  constructor(
    environment: NodeJS.ProcessEnv = process.env,
    rootPaths?: readonly string[],
  ) {
    this.environment = environment;
    this.rootPaths = rootPaths;
  }

  private async ensureIndex(refresh = false) {
    if (!refresh && Date.now() - this.indexedAt < 5 * 60_000) return;
    this.loading ??= this.scan().finally(() => {
      this.loading = undefined;
    });
    await this.loading;
  }

  private async scan() {
    const allowed = new Set<string>();
    for (const path of this.rootPaths ?? roots(this.environment)) {
      try {
        allowed.add(await realpath(path));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!SKIPPABLE_FS_ERRORS.has(code ?? "")) throw error;
      }
    }
    const indexed: IndexedFace[] = [];
    const seen = new Set<string>();
    let scanned = 0;
    const walk = async (
      root: string,
      directory: string,
      depth: number,
    ): Promise<void> => {
      if (depth > MAX_SCAN_DEPTH || scanned >= MAX_SCAN_FILES) return;
      let entries: import("node:fs").Dirent[];
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (
          SKIPPABLE_FS_ERRORS.has((error as NodeJS.ErrnoException).code ?? "")
        )
          return;
        throw error;
      }
      for (const entry of entries) {
        if (scanned >= MAX_SCAN_FILES) break;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
          await walk(root, path, depth + 1);
          continue;
        }
        if (!entry.isFile() && !entry.isSymbolicLink()) continue;
        const extension = parse(entry.name).ext.toLowerCase();
        if (!FONT_EXTENSIONS.has(extension)) continue;
        scanned++;
        try {
          const realPath = await realpath(path);
          if (
            ![...allowed].some(
              (allowedRoot) =>
                pathKey(realPath) === pathKey(allowedRoot) ||
                pathKey(realPath).startsWith(`${pathKey(allowedRoot)}${sep}`),
            )
          )
            continue;
          const identity = pathKey(realPath);
          if (seen.has(identity)) continue;
          seen.add(identity);
          const metadata = await stat(realPath);
          if (
            !metadata.isFile() ||
            metadata.size < 12 ||
            metadata.size > MAX_SYSTEM_FONT_FILE_BYTES
          )
            continue;
          const reader = headReader(fileReader(realPath, metadata.size));
          const header = await reader.read(0, 4);
          if (
            !header ||
            !isValidSfntOrTtcHeader(
              new Uint8Array([...header, 0, 0, 0, 0, 0, 0, 0, 0]),
            )
          )
            continue;
          const sfntFaces = await readSfntFaces(reader);
          for (const sfntFace of sfntFaces) {
            if (!hasDrawableOutlines(sfntFace)) continue;
            const description = await readDescription(reader, sfntFace);
            if (!description) continue;
            indexed.push({
              ...description,
              weight: normalizeInstalledFontWeight(description.weight),
              drawable: true,
              handle: {
                path: realPath,
                index: sfntFace.index,
                root,
                format: extension.slice(1) as FontHandle["format"],
                size: metadata.size,
              },
            });
          }
        } catch {
          // Ignore a file that changed or cannot be parsed during the scan.
        }
      }
    };
    for (const root of allowed) await walk(root, root, 0);
    this.allowedRoots.clear();
    for (const root of allowed) this.allowedRoots.add(root);
    const byId = new Map<string, IndexedFace>();
    for (const face of indexed) {
      const id = this.id(face.handle);
      byId.set(id, face);
    }
    this.faces = indexed;
    this.byId = byId;
    this.indexedAt = Date.now();
  }

  private id(handle: FontHandle) {
    return createHash("sha256")
      .update(`${handle.path}\0${handle.index}`)
      .digest("hex")
      .slice(0, 20);
  }

  async listFamilies(query: Query = {}) {
    await this.ensureIndex(query.refresh);
    const groups = new Map<
      string,
      {
        family: string;
        localizedNames: Set<string>;
        styles: Set<string>;
        cjk: boolean;
        source: "local";
        faces: IndexedFace[];
      }
    >();
    for (const face of this.faces) {
      const family = face.family;
      const names = [family, ...face.aliases];
      const group = groups.get(family) ?? {
        family,
        localizedNames: new Set(),
        styles: new Set(),
        cjk: names.some(cjkName),
        source: "local" as const,
        faces: [],
      };
      for (const name of names)
        if (name !== family) group.localizedNames.add(name);
      group.styles.add(face.style);
      group.cjk ||= names.some(cjkName);
      group.faces.push(face);
      groups.set(family, group);
    }
    const q = query.q?.trim().toLocaleLowerCase();
    const filtered = [...groups.values()]
      .filter((group) => {
        if (query.cjkOnly && !group.cjk) return false;
        if (
          query.format &&
          !group.faces.some((face) => face.handle.format === query.format)
        )
          return false;
        return (
          !q ||
          [group.family, ...group.localizedNames].some((name) =>
            name.toLocaleLowerCase().includes(q),
          )
        );
      })
      .sort((a, b) => a.family.localeCompare(b.family));
    const limit = query.limit ?? 500;
    const offset = query.offset ?? 0;
    return {
      total: filtered.length,
      returned: Math.min(limit, Math.max(0, filtered.length - offset)),
      offset,
      limit,
      families: filtered.slice(offset, offset + limit).map((group) => ({
        family: group.family,
        localizedNames: [...group.localizedNames],
        styles: [...group.styles],
        cjk: group.cjk,
        source: group.source,
        faces: group.faces.map((face) => ({
          id: this.id(face.handle),
          family: face.family,
          localizedNames: face.aliases,
          style: face.style,
          postscriptName: face.postscriptName,
          format: face.handle.format,
          weight: face.weight,
          italic: face.italic,
          size: face.handle.size,
        })),
      })),
    };
  }

  async formatById(id: string, mode: "face" | "raw" = "face") {
    await this.ensureIndex();
    const format = this.byId.get(id)?.handle.format;
    return format === "ttc" && mode === "face" ? "ttf" : (format ?? null);
  }

  async loadFaceBytesById(id: string, mode: "face" | "raw" = "face") {
    await this.ensureIndex();
    const face = this.byId.get(id);
    if (!face) return null;
    const { path, size, format, index } = face.handle;
    try {
      const realPath = await realpath(path);
      if (
        ![...this.allowedRoots].some(
          (allowedRoot) =>
            pathKey(realPath) === pathKey(allowedRoot) ||
            pathKey(realPath).startsWith(`${pathKey(allowedRoot)}${sep}`),
        )
      )
        return null;
      const metadata = await stat(realPath);
      if (
        !metadata.isFile() ||
        metadata.size !== size ||
        size > MAX_SYSTEM_FONT_FILE_BYTES
      )
        return null;
      const bytes = await readWhole(realPath);
      if (!isValidSfntOrTtcHeader(bytes)) return null;
      if (format !== "ttc" || mode === "raw") return new Uint8Array(bytes);
      const sfntFaces = await readSfntFaces(bufferReader(bytes));
      const selected = sfntFaces.find((entry) => entry.index === index);
      return selected ? standaloneFace(new Uint8Array(bytes), selected) : null;
    } catch {
      return null;
    }
  }

  async loadFaceForOpenPencil(family: string, style: string) {
    await this.ensureIndex();
    const selected = chooseInstalledFace(this.faces, family, style);
    if (!selected) return null;
    try {
      return await loadInstalledFace(
        [selected],
        family,
        style,
        async (handle) => {
          try {
            const { path, index, size } = handle;
            const realPath = await realpath(path);
            if (
              ![...this.allowedRoots].some(
                (allowedRoot) =>
                  pathKey(realPath) === pathKey(allowedRoot) ||
                  pathKey(realPath).startsWith(`${pathKey(allowedRoot)}${sep}`),
              )
            )
              return null;
            const metadata = await stat(realPath);
            if (
              !metadata.isFile() ||
              metadata.size !== size ||
              size > MAX_SYSTEM_FONT_FILE_BYTES
            )
              return null;
            const data = await readWhole(realPath);
            if (!isValidSfntOrTtcHeader(data)) return null;
            return { data: new Uint8Array(data), index };
          } catch {
            return null;
          }
        },
      );
    } catch {
      return null;
    }
  }

  async findPostScriptFace(postscriptName: string): Promise<{
    family: string;
    style: string;
    weight: number;
    italic: boolean;
  } | null> {
    await this.ensureIndex();
    return installedPostScriptFace(this.faces, postscriptName);
  }
}

async function readDescription(reader: FontFileReader, face: SfntFace) {
  const bytes = await readTableSubset(reader, face, [
    "name",
    "OS/2",
    "head",
    "fvar",
  ]);
  return bytes ? describeInstalledFace(bytes) : null;
}
