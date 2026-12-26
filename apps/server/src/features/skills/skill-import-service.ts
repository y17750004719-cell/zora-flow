import { structuredLogger } from "../../utils/structured-logger.js";
import { SkillImportError } from "./skill-import-budget.js";
import { importFromGitHub } from "./skill-import-github.js";
import {
  type ImportedSkill,
  detectImportSource,
} from "./skill-import-manifest.js";
import { importFromTarballUrl } from "./skill-import-tarball.js";

export { SkillImportError } from "./skill-import-budget.js";
export { importFromGitHub } from "./skill-import-github.js";
export {
  detectImportSource,
  isBinaryFile,
  parseSkillManifest,
} from "./skill-import-manifest.js";
export type {
  ImportedSkill,
  ImportedSkillFile,
  ImportSourceType,
  SkillManifest,
} from "./skill-import-manifest.js";
export { importFromTarballUrl } from "./skill-import-tarball.js";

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
