import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tableRows } from "../../../../apps/server/src/database/file-store.js";
import { FileDatabase } from "../../../../apps/server/src/database/file-store.js";
import { bootstrapViewer } from "../../../../apps/server/src/database/operations.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { seedSystemSkills } from "../../../../apps/server/src/features/bootstrap/seed-system-skills.js";

it("seeds bundled skills and files once without replacing disabled or edited skills", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-skill-seed-"));
  try {
    const db = new FileDatabase(join(root, "data"));
    await db.transaction(bootstrapViewer);
    const skillRoot = join(root, "skills");
    await mkdir(join(skillRoot, "test", "references"), { recursive: true });
    await writeFile(
      join(skillRoot, "test", "SKILL.md"),
      "---\nname: Test\ndescription: A bundled skill\n---\nBody",
    );
    await writeFile(join(skillRoot, "test", "references", "guide.md"), "Guide");
    await writeFile(
      join(skillRoot, "test", "font.ttf"),
      Buffer.from([0, 255, 0]),
    );
    await seedSystemSkills(db, skillRoot);
    await db.transaction(
      (state) => {
        expect(state.skills).toHaveLength(1);
        expect(state.skill_files).toHaveLength(1);
        expect(tableRows(state, "skill_files")[0]).toMatchObject({
          file_path: "references/guide.md",
          content: "Guide",
        });
        const skill = tableRows(state, "skills")[0];
        const installed = tableRows(state, "workspace_skills")[0];
        assert(skill && installed);
        skill.skill_content = "Edited";
        installed.enabled = false;
      },
      ["skills", "skill_files", "workspace_skills"],
    );
    await seedSystemSkills(db, skillRoot);
    await db.transaction(
      (state) => {
        expect(state.skills).toHaveLength(1);
        expect(tableRows(state, "skills")[0]?.skill_content).toBe("Edited");
        expect(tableRows(state, "workspace_skills")[0]?.enabled).toBe(false);
      },
      ["skills", "skill_files", "workspace_skills"],
    );
  } finally {
    closeSqlite(join(root, "data"));
    await rm(root, { recursive: true, force: true });
  }
});
