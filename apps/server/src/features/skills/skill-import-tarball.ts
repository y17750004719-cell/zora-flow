import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { Parser as TarParser } from "tar";
import { structuredLogger } from "../../utils/structured-logger.js";
import {
  SKILL_IMPORT_BYTES,
  SkillImportBudget,
  SkillImportError,
} from "./skill-import-budget.js";
import {
  type ImportedSkill,
  type ImportedSkillFile,
  type SkillManifest,
  detectMimeType,
  isBinaryFile,
  parseSkillManifest,
} from "./skill-import-manifest.js";

// ── Tarball Importer ──────────────────────────────────────────────────────

/** In-memory file extracted from a tarball */
interface TarballEntry {
  /** Path within the tarball (after stripping the root prefix) */
  path: string;
  /** Raw text content */
  content: string;
}

const SKILL_DIR = /^(scripts|references|assets)\//i;

async function extractTarballEntries(
  budget: SkillImportBudget,
  response: Response,
): Promise<TarballEntry[]> {
  const body = budget.body(response, SKILL_IMPORT_BYTES);
  const entries: TarballEntry[] = [];
  let rootPrefix: string | undefined;
  let parserError: Error | undefined;
  const parser = new TarParser({
    strict: true,
    zstd: false,
    onReadEntry(entry) {
      const entryPath = entry.path.replace(/^\.\//, "");
      const safe =
        entryPath &&
        !entryPath.startsWith("/") &&
        // biome-ignore lint/suspicious/noControlCharactersInRegex: Archive paths must reject every ASCII control character.
        !/[\\:\x00-\x1f]/.test(entryPath) &&
        !entryPath
          .split("/")
          .some((component) => component === "." || component === "..");
      const isFile = entry.type === "File";
      budget.entry(
        isFile ? "file" : entry.type === "Directory" ? "dir" : "other",
        isFile ? entry.size : undefined,
      );
      if (!safe) {
        entry.resume();
        return;
      }
      if (rootPrefix === undefined) {
        const slash = entryPath.indexOf("/");
        rootPrefix =
          slash >= 0 && !SKILL_DIR.test(entryPath)
            ? entryPath.slice(0, slash + 1)
            : "";
      }
      const path = entryPath.startsWith(rootPrefix)
        ? entryPath.slice(rootPrefix.length)
        : entryPath;
      const relevant =
        /(^|\/)SKILL\.MD$/i.test(path) ||
        /^(README\.MD|package\.json)$/i.test(path) ||
        SKILL_DIR.test(path);
      if (!isFile || !relevant || isBinaryFile(path)) {
        entry.resume();
        return;
      }
      const chunks: Buffer[] = [];
      entry.on("data", (chunk: Buffer) => chunks.push(chunk));
      entry.on("end", () =>
        entries.push({ path, content: Buffer.concat(chunks).toString("utf8") }),
      );
    },
  });
  parser.on("error", (error: Error) => {
    parserError ??= error;
  });
  parser.on("ignoredEntry", () => budget.entry("other"));

  const archiveError = (error: unknown) =>
    error instanceof SkillImportError
      ? error
      : new SkillImportError(
          "tarball_extract_error",
          `Failed to extract tarball: ${error instanceof Error ? error.message : "invalid archive"}`,
        );
  const rejectArchive = (error: unknown) => budget.abort(archiveError(error));
  const gzip = (chunk: Buffer) => chunk[0] === 0x1f && chunk[1] === 0x8b;
  try {
    let first = Buffer.alloc(0);
    while (first.length < 2) {
      const next = await body.next();
      if (next.done) break;
      first = Buffer.concat([first, next.value]);
    }
    const input = Readable.from(
      (async function* () {
        yield first;
        yield* body;
      })(),
    );
    let unpacked = 0;
    let firstByte: number | undefined;
    const output = new Writable({
      write(chunk: Buffer, _encoding, done) {
        try {
          if (!unpacked) {
            firstByte = chunk[0];
            if (gzip(chunk))
              throw new Error("Unexpected nested archive compression.");
          } else if (
            unpacked === 1 &&
            firstByte === 0x1f &&
            chunk[0] === 0x8b
          ) {
            throw new Error("Unexpected nested archive compression.");
          }
          unpacked += chunk.length;
          if (unpacked > SKILL_IMPORT_BYTES) budget.exceed("32 MiB unpacked");
          parser.write(chunk);
          if (parserError) rejectArchive(parserError);
          done(parserError);
        } catch (error) {
          rejectArchive(error);
          done(error as Error);
        }
      },
      final(done) {
        try {
          parser.end();
          done(parserError);
        } catch (error) {
          done(error as Error);
        }
      },
    });
    if (gzip(first)) {
      const decompressor = createGunzip();
      decompressor.once("error", rejectArchive);
      await pipeline(input, decompressor, output, { signal: budget.signal });
    } else {
      await pipeline(input, output, { signal: budget.signal });
    }
    return entries;
  } catch (error) {
    throw archiveError(error);
  } finally {
    await body.return(undefined);
  }
}

export async function importFromTarballUrl(
  url: string,
): Promise<ImportedSkill> {
  const budget = new SkillImportBudget();
  return budget.run(() => importTarball(budget, url));
}

async function importTarball(
  budget: SkillImportBudget,
  url: string,
): Promise<ImportedSkill> {
  structuredLogger.info("skill_import_tarball_download", { url });
  const response = await budget.request(url, {
    "User-Agent": "Zora-Skill-Importer/1.0",
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new SkillImportError(
      "tarball_extract_error",
      `Failed to download tarball: HTTP ${response.status} ${response.statusText} for ${url}`,
    );
  }
  const entries = await extractTarballEntries(budget, response);

  // Find SKILL.md (case-insensitive, at the root level after prefix stripping)
  const skillMdEntry = entries.find((e) => e.path.toUpperCase() === "SKILL.MD");

  // Also look for SKILL.md in subdirectories (multi-skill packages like skills/xxx/SKILL.md)
  const nestedSkillMd = !skillMdEntry
    ? entries.find((e) => /\/SKILL\.MD$/i.test(e.path))
    : null;

  // Fallback: use README.md + package.json when no SKILL.md exists
  const readmeEntry = entries.find((e) => e.path.toUpperCase() === "README.MD");
  const pkgJsonEntry = entries.find((e) => e.path === "package.json");

  const effectiveSkillMd = skillMdEntry ?? nestedSkillMd;

  let manifest: SkillManifest;
  let skillContent: string;

  if (effectiveSkillMd) {
    manifest = parseSkillManifest(effectiveSkillMd.content);
    skillContent = effectiveSkillMd.content;
  } else if (pkgJsonEntry) {
    // Fallback: build manifest from package.json + use README as content
    let pkgJson: Record<string, unknown>;
    try {
      pkgJson = JSON.parse(pkgJsonEntry.content) as Record<string, unknown>;
    } catch {
      throw new SkillImportError(
        "manifest_parse_error",
        `Failed to parse package.json in tarball: ${url}`,
      );
    }
    const pkgName = (pkgJson.name as string) ?? "unknown-skill";
    const shortName = pkgName.replace(/^@[^/]+\//, ""); // strip scope
    manifest = {
      name: shortName,
      description: (pkgJson.description as string) ?? "Imported from npm",
    };
    if (pkgJson.version) manifest.version = pkgJson.version as string;
    if (pkgJson.license) manifest.license = pkgJson.license as string;
    if (typeof pkgJson.author === "string") manifest.author = pkgJson.author;
    else if (
      typeof pkgJson.author === "object" &&
      pkgJson.author !== null &&
      "name" in pkgJson.author &&
      typeof pkgJson.author.name === "string"
    ) {
      manifest.author = pkgJson.author.name;
    }

    // Use README.md as skill content, or a minimal placeholder
    skillContent =
      readmeEntry?.content ?? `# ${shortName}\n\n${manifest.description}`;

    structuredLogger.info("skill_import_manifest_fallback", { shortName });
  } else {
    throw new SkillImportError(
      "manifest_not_found",
      `Neither SKILL.md nor package.json found in tarball: ${url}`,
    );
  }

  structuredLogger.info("skill_import_tarball_manifest_parsed", {
    name: manifest.name,
    version: manifest.version ?? "unversioned",
  });

  // Collect files from allowed subdirectories
  const files: ImportedSkillFile[] = entries
    .filter(({ path }) => SKILL_DIR.test(path) && !isBinaryFile(path))
    .map((entry) => ({
      filePath: entry.path,
      content: entry.content,
      mimeType: detectMimeType(entry.path),
    }));

  structuredLogger.info("skill_import_tarball_complete", {
    url,
    fileCount: files.length,
  });

  return {
    manifest,
    skillContent,
    files,
    sourceUrl: url,
  };
}
