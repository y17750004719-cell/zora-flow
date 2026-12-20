/**
 * Skill Import Service
 *
 * Parses and imports skills from external sources (GitHub repos, npm tarballs).
 * Skills follow the agentskills.io standard: a directory containing SKILL.md
 * (YAML frontmatter + markdown body) plus optional scripts/, references/, assets/.
 *
 * @module skill-import-service
 */

import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import yaml from "js-yaml";
import { Parser as TarParser } from "tar";
import { structuredLogger } from "../../utils/structured-logger.js";
import {
  SKILL_IMPORT_BYTES,
  SkillImportBudget,
  SkillImportError,
} from "./skill-import-budget.js";
export { SkillImportError } from "./skill-import-budget.js";

// ── Types ─────────────────────────────────────────────────────────────────

/** Parsed YAML frontmatter from SKILL.md */
export interface SkillManifest {
  name: string;
  description: string;
  license?: string;
  version?: string;
  author?: string;
  metadata?: Record<string, unknown>;
}

/** A single file included with the skill (scripts/, references/, assets/) */
export interface ImportedSkillFile {
  /** Relative path within the skill directory, e.g. "scripts/analyze.py" */
  filePath: string;
  /** Raw text content */
  content: string;
  /** Detected MIME type based on extension */
  mimeType: string;
}

/** Complete imported skill ready for persistence */
export interface ImportedSkill {
  manifest: SkillManifest;
  /** Full raw SKILL.md content (frontmatter + body) */
  skillContent: string;
  /** Associated files in scripts/, references/, assets/ */
  files: ImportedSkillFile[];
  /** Original URL the skill was imported from */
  sourceUrl: string;
}

/** Classification of an import URL */
export type ImportSourceType = "github" | "npm-tarball" | "zip" | "unknown";

// ── MIME Type Detection ───────────────────────────────────────────────────

const EXTENSION_MIME_MAP: Record<string, string> = {
  ".py": "text/x-python",
  ".js": "text/javascript",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".jsx": "text/javascript",
  ".sh": "text/x-shellscript",
  ".bash": "text/x-shellscript",
  ".zsh": "text/x-shellscript",
  ".md": "text/markdown",
  ".json": "application/json",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".toml": "text/toml",
  ".xml": "application/xml",
  ".html": "text/html",
  ".css": "text/css",
  ".sql": "text/x-sql",
  ".r": "text/x-r",
  ".rb": "text/x-ruby",
  ".go": "text/x-go",
  ".rs": "text/x-rust",
  ".java": "text/x-java",
  ".kt": "text/x-kotlin",
  ".swift": "text/x-swift",
  ".c": "text/x-c",
  ".cpp": "text/x-c++",
  ".h": "text/x-c",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".env": "text/plain",
};

/** Binary extensions that should be skipped during text-based import */
const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".bmp",
  ".ico",
  ".webp",
  ".svg",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".wasm",
  ".mp3",
  ".mp4",
  ".wav",
  ".avi",
  ".mov",
]);

function detectMimeType(filePath: string): string {
  const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  return EXTENSION_MIME_MAP[ext] ?? "text/plain";
}

export function isBinaryFile(filePath: string): boolean {
  const ext = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

// ── Frontmatter Parser ────────────────────────────────────────────────────

/**
 * Parse YAML frontmatter from SKILL.md content.
 *
 * Expects the file to start with `---` followed by YAML, then `---` to close.
 * Everything after the closing `---` is the markdown body.
 *
 * @throws SkillImportError if frontmatter is missing or invalid
 */
export function parseSkillManifest(skillMdContent: string): SkillManifest {
  const trimmed = skillMdContent.trimStart();

  if (!trimmed.startsWith("---")) {
    throw new SkillImportError(
      "manifest_parse_error",
      "Invalid SKILL.md: missing YAML frontmatter (file must start with '---')",
    );
  }

  // Find the closing --- (skip the opening one)
  const closingIndex = trimmed.indexOf("\n---", 3);
  if (closingIndex === -1) {
    throw new SkillImportError(
      "manifest_parse_error",
      "Invalid SKILL.md: missing closing '---' for YAML frontmatter",
    );
  }

  const yamlBlock = trimmed.slice(3, closingIndex).trim();
  if (!yamlBlock) {
    throw new SkillImportError(
      "manifest_parse_error",
      "Invalid SKILL.md: empty YAML frontmatter block",
    );
  }

  let parsed: unknown;
  try {
    parsed = yaml.load(yamlBlock);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new SkillImportError(
      "manifest_parse_error",
      `Invalid SKILL.md: YAML parse error - ${message}`,
    );
  }

  if (!parsed || typeof parsed !== "object") {
    throw new SkillImportError(
      "manifest_parse_error",
      "Invalid SKILL.md: frontmatter must be a YAML mapping",
    );
  }

  const raw = parsed as Record<string, unknown>;

  // Validate required fields
  if (!raw.name || typeof raw.name !== "string") {
    throw new SkillImportError(
      "manifest_validation_error",
      "Invalid SKILL.md frontmatter: missing required field 'name'",
    );
  }
  if (!raw.description || typeof raw.description !== "string") {
    throw new SkillImportError(
      "manifest_validation_error",
      "Invalid SKILL.md frontmatter: missing required field 'description'",
    );
  }

  const manifest: SkillManifest = {
    name: raw.name,
    description: raw.description,
  };

  // Only assign optional fields when present (exactOptionalPropertyTypes)
  if (typeof raw.license === "string") manifest.license = raw.license;
  if (typeof raw.version === "string") manifest.version = raw.version;
  if (typeof raw.author === "string") manifest.author = raw.author;
  if (isPlainObject(raw.metadata)) {
    manifest.metadata = raw.metadata as Record<string, unknown>;
  }

  return manifest;
}

// ── URL Type Detection ────────────────────────────────────────────────────

/**
 * Detect the import source type from a URL string.
 *
 * - GitHub: matches github.com/{owner}/{repo}
 * - npm tarball: ends with .tgz/.tar.gz, or contains registry.npmjs.org
 * - zip: ends with .zip or .skill
 * - unknown: anything else
 */
export function detectImportSource(url: string): ImportSourceType {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "unknown";
  }

  const hostname = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();

  // GitHub detection
  if (hostname === "github.com" || hostname === "www.github.com") {
    return "github";
  }

  // npm tarball detection
  if (hostname === "registry.npmjs.org") {
    return "npm-tarball";
  }
  if (pathname.endsWith(".tgz") || pathname.endsWith(".tar.gz")) {
    return "npm-tarball";
  }

  // ZIP detection (future support)
  if (pathname.endsWith(".zip") || pathname.endsWith(".skill")) {
    return "zip";
  }

  return "unknown";
}

// ── GitHub Importer ───────────────────────────────────────────────────────

/** Parsed components from a GitHub URL */
interface GitHubUrlInfo {
  owner: string;
  repo: string;
  /** Optional path within the repo, e.g. "skills/my-skill" */
  path: string;
  /** Branch/ref extracted from the URL, e.g. "main" */
  ref: string | null;
}

/** GitHub Contents API response item */
interface GitHubContentItem {
  name: string;
  path: string;
  type: "file" | "dir" | "symlink" | "submodule";
  download_url: string | null;
  size: number;
}

/**
 * Parse a GitHub URL into its constituent parts.
 *
 * Supported formats:
 * - https://github.com/owner/repo
 * - https://github.com/owner/repo/tree/main/path/to/skill
 * - https://github.com/owner/repo/tree/branch/path
 */
function parseGitHubUrl(url: string): GitHubUrlInfo {
  const parsed = new URL(url);
  const segments = parsed.pathname.split("/").filter((s) => s.length > 0);

  if (segments.length < 2) {
    throw new SkillImportError(
      "github_fetch_error",
      `Invalid GitHub URL: expected github.com/{owner}/{repo}, got: ${url}`,
    );
  }

  const owner = segments[0];
  const repoSegment = segments[1];
  if (!owner || !repoSegment) {
    throw new SkillImportError(
      "github_fetch_error",
      `Invalid GitHub URL: expected github.com/{owner}/{repo}, got: ${url}`,
    );
  }
  const repo = repoSegment.replace(/\.git$/, "");

  // Default: root of the repo, no specific ref
  let ref: string | null = null;
  let path = "";

  // Handle /tree/{ref}/... or /blob/{ref}/... patterns
  if (
    segments.length >= 4 &&
    (segments[2] === "tree" || segments[2] === "blob")
  ) {
    const requestedRef = segments[3];
    if (!requestedRef) {
      throw new SkillImportError(
        "github_fetch_error",
        `Invalid GitHub URL: ${url}`,
      );
    }
    ref = requestedRef;
    path = segments.slice(4).join("/");
  } else if (segments.length > 2) {
    // Fallback: treat remaining segments as a path
    path = segments.slice(2).join("/");
  }

  return { owner, repo, ref, path };
}

/**
 * Fetch a resource from the GitHub API with rate-limit awareness.
 *
 * @throws SkillImportError on non-2xx responses
 */
async function githubApiFetch(
  budget: SkillImportBudget,
  url: string,
): Promise<Response> {
  structuredLogger.info("skill_import_github_request", { url });

  const response = await budget.request(url, {
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "Zora-Skill-Importer/1.0",
  });

  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    // Provide helpful messages for common error codes
    const rateLimitRemaining = response.headers.get("x-ratelimit-remaining");
    if (response.status === 403 && rateLimitRemaining === "0") {
      const resetTime = response.headers.get("x-ratelimit-reset");
      const resetDate = resetTime
        ? new Date(Number(resetTime) * 1000).toISOString()
        : "unknown";
      throw new SkillImportError(
        "github_fetch_error",
        `GitHub API rate limit exceeded. Resets at ${resetDate}. Consider using a GitHub token.`,
      );
    }

    if (response.status === 404) {
      throw new SkillImportError(
        "github_fetch_error",
        `GitHub repository or path not found: ${url}`,
      );
    }

    throw new SkillImportError(
      "github_fetch_error",
      `Failed to fetch GitHub repository: HTTP ${response.status} ${response.statusText}`,
    );
  }

  return response;
}

/**
 * List directory contents using the GitHub Contents API.
 */
async function listGitHubDirectory(
  budget: SkillImportBudget,
  owner: string,
  repo: string,
  path: string,
  ref: string | null,
): Promise<GitHubContentItem[]> {
  const encodedPath = path
    ? `/${encodeURIComponent(path).replace(/%2F/g, "/")}`
    : "";
  let apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents${encodedPath}`;
  if (ref) {
    apiUrl += `?ref=${encodeURIComponent(ref)}`;
  }

  const response = await githubApiFetch(budget, apiUrl);
  const raw = await budget.text(response);
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new SkillImportError(
      "github_fetch_error",
      "Invalid GitHub contents response.",
    );
  }
  const items = (Array.isArray(data) ? data : [data]) as GitHubContentItem[];
  for (const item of items) {
    if (
      !item ||
      typeof item.name !== "string" ||
      typeof item.path !== "string" ||
      typeof item.type !== "string"
    ) {
      throw new SkillImportError(
        "github_fetch_error",
        "Invalid GitHub contents entry.",
      );
    }
    budget.entry(
      item.type,
      item.type === "file" && !isBinaryFile(item.name) ? item.size : undefined,
    );
  }
  return items;
}

/**
 * Download a file's text content from its download_url.
 */
async function downloadGitHubFile(
  budget: SkillImportBudget,
  downloadUrl: string,
): Promise<string> {
  const response = await budget.request(downloadUrl, {
    "User-Agent": "Zora-Skill-Importer/1.0",
  });

  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new SkillImportError(
      "github_fetch_error",
      `Failed to download file from GitHub: HTTP ${response.status} for ${downloadUrl}`,
    );
  }

  return budget.text(response);
}

/**
 * Recursively collect files from a GitHub directory that match
 * the allowed subdirectory pattern (scripts/, references/, assets/).
 */
async function collectGitHubFiles(
  budget: SkillImportBudget,
  owner: string,
  repo: string,
  basePath: string,
  ref: string | null,
  parentRelative: string,
): Promise<ImportedSkillFile[]> {
  const items = await listGitHubDirectory(budget, owner, repo, basePath, ref);
  const files: ImportedSkillFile[] = [];

  for (const item of items) {
    const relativePath = parentRelative
      ? `${parentRelative}/${item.name}`
      : item.name;

    if (item.type === "file") {
      // Skip binary files
      if (isBinaryFile(item.name)) {
        structuredLogger.info("skill_import_binary_skipped", { relativePath });
        continue;
      }

      if (!item.download_url) {
        structuredLogger.warn("skill_import_missing_download_url", {
          path: item.path,
        });
        continue;
      }

      const content = await downloadGitHubFile(budget, item.download_url);
      files.push({
        filePath: relativePath,
        content,
        mimeType: detectMimeType(item.name),
      });
    } else if (item.type === "dir") {
      // Recurse into subdirectories
      const nested = await collectGitHubFiles(
        budget,
        owner,
        repo,
        item.path,
        ref,
        relativePath,
      );
      files.push(...nested);
    }
    // Skip symlinks and submodules silently
  }

  return files;
}

/**
 * Import a skill from a GitHub repository URL.
 *
 * Supports URLs pointing to:
 * - A repo root containing SKILL.md
 * - A subdirectory within a repo containing SKILL.md
 *
 * Downloads SKILL.md and all files under scripts/, references/, assets/.
 */
export async function importFromGitHub(
  repoUrl: string,
): Promise<ImportedSkill> {
  const budget = new SkillImportBudget();
  return budget.run(() => importGitHub(budget, repoUrl));
}

async function importGitHub(
  budget: SkillImportBudget,
  repoUrl: string,
): Promise<ImportedSkill> {
  const { owner, repo, path, ref } = parseGitHubUrl(repoUrl);
  structuredLogger.info("skill_import_github_started", {
    owner,
    repo,
    path,
    ref: ref ?? "default",
  });

  // Step 1: List the target directory contents
  const contents = await listGitHubDirectory(budget, owner, repo, path, ref);

  // Step 2: Find SKILL.md
  const skillMdItem = contents.find(
    (item) => item.type === "file" && item.name.toUpperCase() === "SKILL.MD",
  );

  if (!skillMdItem?.download_url) {
    throw new SkillImportError(
      "manifest_not_found",
      `SKILL.md not found in repository: ${owner}/${repo}/${path}`,
    );
  }

  const skillContent = await downloadGitHubFile(
    budget,
    skillMdItem.download_url,
  );
  const manifest = parseSkillManifest(skillContent);

  structuredLogger.info("skill_import_manifest_parsed", {
    name: manifest.name,
    version: manifest.version ?? "unversioned",
  });

  // Step 3: Collect files from allowed subdirectories
  const allowedDirs = ["scripts", "references", "assets"];
  const files: ImportedSkillFile[] = [];

  for (const item of contents) {
    if (item.type !== "dir" || !allowedDirs.includes(item.name.toLowerCase())) {
      continue;
    }

    const dirFiles = await collectGitHubFiles(
      budget,
      owner,
      repo,
      item.path,
      ref,
      item.name,
    );
    files.push(...dirFiles);
  }

  structuredLogger.info("skill_import_github_complete", {
    owner,
    repo,
    fileCount: files.length,
  });

  return {
    manifest,
    skillContent,
    files,
    sourceUrl: repoUrl,
  };
}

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

// ── Main Entry Point ──────────────────────────────────────────────────────

/**
 * Import a skill from a URL. Automatically detects the source type and
 * delegates to the appropriate importer.
 *
 * @param url GitHub repo URL or tarball URL
 * @returns Parsed skill with manifest, content, and associated files
 * @throws SkillImportError for all import failures
 *
 * @example
 * ```ts
 * const skill = await importSkillFromUrl("https://github.com/user/repo/tree/main/skills/my-skill");
 * console.log(skill.manifest.name); // "my-skill"
 * ```
 */
export async function importSkillFromUrl(url: string): Promise<ImportedSkill> {
  const source = detectImportSource(url);

  structuredLogger.info("skill_import_requested", { url, source });

  switch (source) {
    case "github":
      return importFromGitHub(url);

    case "npm-tarball":
      return importFromTarballUrl(url);

    case "zip":
      // TODO: Implement ZIP support when needed
      throw new SkillImportError(
        "unsupported_source",
        "ZIP import is not yet supported. Use a GitHub URL or npm tarball (.tgz) instead.",
      );

    case "unknown":
      throw new SkillImportError(
        "unsupported_source",
        `Unsupported import URL format: ${url}. Supported: GitHub repos, npm tarballs (.tgz/.tar.gz)`,
      );
  }
}

// ── Utilities ─────────────────────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
