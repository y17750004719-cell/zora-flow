import yaml from "js-yaml";
import { SkillImportError } from "./skill-import-budget.js";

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

export function detectMimeType(filePath: string): string {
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

// ── Utilities ─────────────────────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
