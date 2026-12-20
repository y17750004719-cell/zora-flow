import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { LOCAL_WORKSPACE_ID } from "@zora/shared";
import { tableRows } from "../../database/file-store.js";
import type { FileDatabase } from "../../database/file-store.js";
import { insertRecord } from "../../database/records.js";
import {
  type SkillManifest,
  isBinaryFile,
  parseSkillManifest,
} from "../skills/skill-import-service.js";

export async function seedSystemSkills(db: FileDatabase, root: string) {
  const existing = await db.transaction(
    (state) => new Set(tableRows(state, "skills").map((s) => s.slug)),
    ["skills"],
  );
  const entries = await readdir(root, { withFileTypes: true });
  const skills: Array<{
    slug: string;
    content: string;
    manifest: SkillManifest;
    files: Array<{ file_path: string; content: string }>;
  }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || existing.has(entry.name)) continue;
    const folder = join(root, entry.name);
    const content = await readFile(join(folder, "SKILL.md"), "utf8");
    const files: Array<{ file_path: string; content: string }> = [];
    async function collect(prefix = "") {
      for (const file of await readdir(join(folder, prefix), {
        withFileTypes: true,
      })) {
        const path = prefix ? `${prefix}/${file.name}` : file.name;
        if (file.isDirectory()) await collect(path);
        else if (
          file.isFile() &&
          path !== "SKILL.md" &&
          !file.name.startsWith(".") &&
          !isBinaryFile(path)
        )
          files.push({
            file_path: path,
            content: await readFile(join(folder, path), "utf8"),
          });
      }
    }
    await collect();
    skills.push({
      slug: entry.name,
      content,
      manifest: parseSkillManifest(content),
      files,
    });
  }
  if (!skills.length) return;
  await db.transaction(
    (state) => {
      for (const { slug, content, manifest, files } of skills) {
        if (tableRows(state, "skills").some((s) => s.slug === slug)) continue;
        const skill = insertRecord(state, "skills", {
          slug,
          name: manifest.name,
          description: manifest.description,
          author: manifest.author ?? "Zora",
          version: manifest.version ?? "1.0.0",
          license: manifest.license ?? null,
          metadata: manifest.metadata ?? null,
          category: "design",
          source: "system",
          skill_content: content,
        });
        for (const file of files)
          insertRecord(state, "skill_files", { skill_id: skill.id, ...file });
        insertRecord(state, "workspace_skills", {
          workspace_id: LOCAL_WORKSPACE_ID,
          skill_id: skill.id,
        });
      }
    },
    ["skills", "skill_files", "workspace_skills", "workspaces"],
  );
}
