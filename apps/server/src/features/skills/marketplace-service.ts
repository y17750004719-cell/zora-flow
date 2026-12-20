/**
 * Marketplace Service for skills.sh
 *
 * Skills on skills.sh are NOT npm packages — they are GitHub repositories
 * containing SKILL.md files. The skills.sh platform provides:
 * - A web frontend for browsing/searching skills
 * - A download API that returns skill files as JSON
 *
 * API endpoints:
 * - Download: GET https://skills.sh/api/download/{owner}/{repo}/{slug}
 *   Returns: { files: [{path, contents}], hash }
 *
 * For search, we use the npm registry as a discovery layer (packages with
 * "agent-skill" keyword link back to GitHub repos), then install via
 * GitHub import or skills.sh download API.
 *
 * @module marketplace-service
 */

import { structuredLogger } from "../../utils/structured-logger.js";
import {
  type ImportedSkill,
  SkillImportError,
  importFromGitHub,
  importFromTarballUrl,
  parseSkillManifest,
} from "./skill-import-service.js";

// ── Constants ──────────────────────────────────────────────────────────────

const NPM_REGISTRY_BASE = "https://registry.npmjs.org";
const SKILLS_SH_BASE = "https://skills.sh";
const SKILL_KEYWORD = "agent-skill";
const USER_AGENT = "Zora-Marketplace/1.0";
const MAX_PAGE_SIZE = 50;
const FETCH_TIMEOUT_MS = 15_000;

// ── Error Class ────────────────────────────────────────────────────────────

export class MarketplaceError extends Error {
  constructor(
    public readonly code:
      | "search_failed"
      | "package_not_found"
      | "install_failed",
    message: string,
  ) {
    super(message);
    this.name = "MarketplaceError";
  }
}

// ── Types ──────────────────────────────────────────────────────────────────

export interface MarketplaceSkill {
  packageName: string;
  name: string;
  description: string;
  author: string;
  version: string;
  downloads: number;
  keywords: string[];
  homepage?: string;
  repository?: string;
  license?: string;
}

export interface MarketplaceSearchResult {
  skills: MarketplaceSkill[];
  total: number;
}

export interface MarketplaceSkillDetail extends MarketplaceSkill {
  readme: string;
  versions: string[];
  tarballUrl: string;
  /** GitHub repo URL if discoverable (for skills.sh download API) */
  repoUrl?: string;
}

// ── Internal Helpers ───────────────────────────────────────────────────────

async function registryFetch(url: string): Promise<Response> {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (response.status === 404) {
    throw new MarketplaceError(
      "package_not_found",
      `Package not found: ${url}`,
    );
  }
  if (!response.ok) {
    throw new MarketplaceError(
      "search_failed",
      `Registry request failed: ${response.status} for ${url}`,
    );
  }
  return response;
}

/**
 * Try to extract a GitHub repo URL from npm package metadata.
 * Looks at repository field and homepage.
 */
function extractGitHubRepo(pkg: Record<string, unknown>): string | undefined {
  // Check repository field
  const repo = pkg.repository;
  if (typeof repo === "string" && repo.includes("github.com")) {
    return normalizeGitHubUrl(repo);
  }
  if (repo && typeof repo === "object" && "url" in repo) {
    const repoUrl = (repo as { url: string }).url;
    if (repoUrl.includes("github.com")) {
      return normalizeGitHubUrl(repoUrl);
    }
  }
  // Check homepage
  const homepage = pkg.homepage;
  if (typeof homepage === "string" && homepage.includes("github.com")) {
    return normalizeGitHubUrl(homepage);
  }
  return undefined;
}

function normalizeGitHubUrl(raw: string): string {
  // git+https://github.com/owner/repo.git → https://github.com/owner/repo
  // git://github.com/owner/repo.git → https://github.com/owner/repo
  let url = raw
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/\.git$/, "");
  // Ensure https://
  if (url.startsWith("github.com")) {
    url = `https://${url}`;
  }
  return url;
}

// ── Search ─────────────────────────────────────────────────────────────────

/**
 * Search the npm registry for skill packages.
 * Uses `keywords:agent-skill` to scope results.
 */
export async function searchMarketplace(
  query: string,
  page = 1,
  limit = 20,
): Promise<MarketplaceSearchResult> {
  const safePage = Math.max(1, Math.min(page, 100));
  const safeLimit = Math.max(1, Math.min(limit, MAX_PAGE_SIZE));
  const offset = (safePage - 1) * safeLimit;

  const searchText = query.trim()
    ? `keywords:${SKILL_KEYWORD} ${query.trim()}`
    : `keywords:${SKILL_KEYWORD}`;

  const params = new URLSearchParams({
    text: searchText,
    size: String(safeLimit),
    from: String(offset),
  });

  structuredLogger.info("marketplace_search_started", {
    query,
    page: safePage,
    limit: safeLimit,
    offset,
  });

  const response = await registryFetch(
    `${NPM_REGISTRY_BASE}/-/v1/search?${params}`,
  );
  const data = (await response.json()) as {
    objects: Array<{
      package: {
        name: string;
        version: string;
        description?: string;
        keywords?: string[];
        author?: { name?: string } | string;
        links?: { npm?: string; homepage?: string; repository?: string };
      };
      score?: { detail?: { popularity?: number } };
    }>;
    total: number;
  };

  const skills: MarketplaceSkill[] = data.objects.map((obj) => {
    const pkg = obj.package;
    const authorName =
      typeof pkg.author === "string"
        ? pkg.author
        : (pkg.author?.name ?? "unknown");

    const result: MarketplaceSkill = {
      packageName: pkg.name,
      name: pkg.name,
      description: pkg.description ?? "",
      author: authorName,
      version: pkg.version,
      downloads: Math.round((obj.score?.detail?.popularity ?? 0) * 20000),
      keywords: pkg.keywords ?? [],
    };
    if (pkg.links?.homepage) result.homepage = pkg.links.homepage;
    if (pkg.links?.repository) result.repository = pkg.links.repository;
    return result;
  });

  structuredLogger.info("marketplace_search_complete", {
    count: skills.length,
    total: data.total,
  });
  return { skills, total: data.total };
}

// ── Detail ─────────────────────────────────────────────────────────────────

/**
 * Get full detail for a package from the npm registry.
 */
export async function getMarketplaceDetail(
  packageName: string,
): Promise<MarketplaceSkillDetail> {
  structuredLogger.info("marketplace_detail_started", { packageName });

  const encoded = encodeURIComponent(packageName).replace("%40", "@");
  const response = await registryFetch(`${NPM_REGISTRY_BASE}/${encoded}`);
  const data = (await response.json()) as Record<string, unknown>;

  const distTags = data["dist-tags"] as Record<string, string> | undefined;
  const latestVersion = distTags?.latest ?? "0.0.0";
  const versions = data.versions as
    | Record<string, Record<string, unknown>>
    | undefined;
  const latestMeta = versions?.[latestVersion];
  const tarballUrl =
    (latestMeta?.dist as { tarball?: string } | undefined)?.tarball ?? "";

  const authorRaw = data.author;
  const authorName =
    typeof authorRaw === "string"
      ? authorRaw
      : ((authorRaw as { name?: string } | undefined)?.name ?? "unknown");

  const repoUrl = extractGitHubRepo(data);

  const result: MarketplaceSkillDetail = {
    packageName,
    name: (data.name as string) ?? packageName,
    description: (data.description as string) ?? "",
    author: authorName,
    version: latestVersion,
    downloads: 0,
    keywords: (data.keywords as string[]) ?? [],
    readme: (data.readme as string) ?? "",
    versions: versions ? Object.keys(versions) : [],
    tarballUrl,
  };

  if (data.license) result.license = data.license as string;
  if (data.homepage) result.homepage = data.homepage as string;
  if (repoUrl) {
    result.repository = repoUrl;
    result.repoUrl = repoUrl;
  }

  structuredLogger.info("marketplace_detail_complete", {
    packageName,
    version: latestVersion,
    versionCount: result.versions.length,
    tarballUrl,
  });

  return result;
}

// ── Install ────────────────────────────────────────────────────────────────

/**
 * Install a skill from the marketplace.
 *
 * Strategy (in order of preference):
 * 1. If package has a GitHub repo link → use skills.sh download API
 * 2. If skills.sh fails → try GitHub import directly
 * 3. Fallback → download npm tarball and extract
 *
 * This multi-strategy approach handles the reality that skills.sh skills
 * are primarily GitHub repos, not npm packages.
 */
export async function installFromMarketplace(
  packageName: string,
): Promise<{ imported: ImportedSkill; packageName: string }> {
  structuredLogger.info("marketplace_install_started", { packageName });

  const detail = await getMarketplaceDetail(packageName);

  // Strategy 1: Try skills.sh download API if we have a GitHub repo
  if (detail.repoUrl) {
    try {
      const imported = await trySkillsShDownload(detail.repoUrl);
      if (imported) {
        structuredLogger.info("marketplace_install_skills_sh", {
          name: imported.manifest.name,
        });
        return { imported, packageName };
      }
    } catch (err) {
      structuredLogger.warn("marketplace_skills_sh_failed", { error: err });
    }

    // Strategy 2: Try direct GitHub import
    try {
      const imported = await importFromGitHub(detail.repoUrl);
      structuredLogger.info("marketplace_install_github", {
        name: imported.manifest.name,
        fileCount: imported.files.length,
      });
      return { imported, packageName };
    } catch (err) {
      structuredLogger.warn("marketplace_github_failed", { error: err });
    }
  }

  // Strategy 3: Fallback to npm tarball
  if (!detail.tarballUrl) {
    throw new MarketplaceError(
      "install_failed",
      `No tarball URL available for ${packageName}`,
    );
  }

  try {
    const imported = await importFromTarballUrl(detail.tarballUrl);
    structuredLogger.info("marketplace_install_tarball", {
      name: imported.manifest.name,
      fileCount: imported.files.length,
    });
    return { imported, packageName };
  } catch (err) {
    if (err instanceof SkillImportError) {
      throw new MarketplaceError(
        "install_failed",
        `Failed to extract skill from "${packageName}": ${err.message}`,
      );
    }
    throw err;
  }
}

// ── skills.sh Download API ─────────────────────────────────────────────────

/**
 * Try to download a skill via the skills.sh download API.
 *
 * The API returns: { files: [{path, contents}], hash }
 * This is the fastest way to get skill files without cloning a repo.
 */
async function trySkillsShDownload(
  repoUrl: string,
): Promise<ImportedSkill | null> {
  // Parse GitHub URL: https://github.com/owner/repo → owner, repo
  const match = repoUrl.match(/github\.com\/([^/]+)\/([^/]+)/);
  if (!match) return null;

  const owner = match[1];
  const repo = match[2];

  // Try to discover skills in the repo via skills.sh
  // skills.sh API: GET /api/download/{owner}/{repo}/{slug}
  // But we don't know the slug yet. Try the repo name as slug first.
  const slug = repo?.replace(/[^a-z0-9-]/gi, "-").toLowerCase() ?? "";

  const downloadUrl = `${SKILLS_SH_BASE}/api/download/${owner}/${repo}/${slug}`;
  structuredLogger.info("marketplace_skills_sh_request", { downloadUrl });

  try {
    const response = await fetch(downloadUrl, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!response.ok) {
      structuredLogger.warn("marketplace_skills_sh_http_error", {
        status: response.status,
        downloadUrl,
      });
      return null;
    }

    const data = (await response.json()) as {
      files?: Array<{ path: string; contents: string }>;
      hash?: string;
    };

    if (!data.files?.length) {
      structuredLogger.warn("marketplace_skills_sh_empty", { downloadUrl });
      return null;
    }

    // Find SKILL.md
    const skillMdFile = data.files.find(
      (f) => f.path.toUpperCase() === "SKILL.MD",
    );

    if (!skillMdFile) {
      structuredLogger.warn("marketplace_skills_sh_missing_manifest", {
        downloadUrl,
      });
      return null;
    }

    const manifest = parseSkillManifest(skillMdFile.contents);

    // Collect scripts/references/assets files
    const ALLOWED_DIR = /^(scripts|references|assets)\//i;
    const files = data.files
      .filter((f) => ALLOWED_DIR.test(f.path))
      .map((f) => ({
        filePath: f.path,
        content: f.contents,
        mimeType: "text/plain",
      }));

    structuredLogger.info("marketplace_skills_sh_complete", {
      name: manifest.name,
      fileCount: files.length,
    });

    return {
      manifest,
      skillContent: skillMdFile.contents,
      files,
      sourceUrl: repoUrl,
    };
  } catch (err) {
    structuredLogger.warn("marketplace_skills_sh_error", { error: err });
    return null;
  }
}
