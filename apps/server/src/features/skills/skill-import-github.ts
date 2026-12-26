import { structuredLogger } from "../../utils/structured-logger.js";
import { SkillImportBudget, SkillImportError } from "./skill-import-budget.js";
import {
  type ImportedSkill,
  type ImportedSkillFile,
  detectMimeType,
  isBinaryFile,
  parseSkillManifest,
} from "./skill-import-manifest.js";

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
