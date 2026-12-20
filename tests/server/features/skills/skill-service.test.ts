import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { createViewerService } from "../../../../apps/server/src/features/bootstrap/ensure-user-foundation.js";
import { importSkillFromUrl } from "../../../../apps/server/src/features/skills/skill-import-service.js";
import { createSkillService } from "../../../../apps/server/src/features/skills/skill-service.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";

vi.mock(
  "../../../../apps/server/src/features/skills/skill-import-service.js",
  () => ({ importSkillFromUrl: vi.fn() }),
);
const roots: string[] = [];
const user = {
  id: LOCAL_USER_ID,
  accessToken: "local",
  email: "",
  userMetadata: {},
};
const input = {
  name: "Test Skill",
  description: "Description",
  category: "custom" as const,
  skillContent: "Instructions",
  files: [{ filePath: "scripts/run.py", content: "print('ok')" }],
};
afterEach(async () => {
  vi.clearAllMocks();
  for (const root of roots.splice(0)) {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "zora-skill-service-"));
  roots.push(root);
  const client = createLocalClient({
    dataRoot: root,
    localStorageRoot: join(root, "storage"),
    port: 3001,
  });
  const viewerService = createViewerService({ getAdminClient: () => client });
  await viewerService.ensureViewer(user);
  const service = createSkillService({
    createUserClient: () => client,
    viewerService,
  });
  return { client, service };
}

it("allocates unique slugs under concurrent creation and supports non-Latin names", async () => {
  const { service } = await fixture();
  const created = await Promise.all(
    Array.from({ length: 5 }, () => service.create(user, input)),
  );
  expect(created.map((skill) => skill.slug).sort()).toEqual([
    "test-skill",
    "test-skill-1",
    "test-skill-2",
    "test-skill-3",
    "test-skill-4",
  ]);
  expect(
    (await service.create(user, { ...input, name: "绘图技能" })).slug,
  ).toBe("skill");
});

it("rolls back both the skill and its files on a duplicate file failure", async () => {
  const { client, service } = await fixture();
  await expect(
    service.create(user, { ...input, files: [...input.files, ...input.files] }),
  ).rejects.toMatchObject({ code: "skill_create_failed" });
  expect(client.database.rows("skills")).toEqual([]);
  expect(client.database.rows("skill_files")).toEqual([]);
});

it("updates content, installs, toggles and cascades deletion in the same database", async () => {
  const { client, service } = await fixture();
  const created = await service.create(user, input);
  await service.install(user, created.id);
  await service.toggle(user, created.id, false);
  expect(await service.listInstalled(user)).toEqual([
    expect.objectContaining({ id: created.id, enabled: false }),
  ]);
  await service.update(user, created.id, {
    name: "Updated",
    skillContent: "New instructions",
  });
  expect(await service.detail(user, created.id)).toMatchObject({
    slug: "updated",
    skillContent: "New instructions",
    files: [expect.objectContaining({ filePath: "scripts/run.py" })],
  });
  await service.remove(user, created.id);
  for (const table of ["skills", "skill_files", "workspace_skills"])
    expect(client.database.rows(table)).toEqual([]);
});

it("protects ownership and system skills across all mutation entry points", async () => {
  const { service, client } = await fixture();
  const created = await service.create(user, input);
  await expect(
    service.remove({ ...user, id: "other" }, created.id),
  ).rejects.toMatchObject({ statusCode: 404 });
  await client.database.transaction(
    (state) => {
      const row = state.skills?.[0];
      if (row) row.source = "system";
    },
    ["skills"],
  );
  await expect(
    service.update(user, created.id, { name: "Overwritten" }),
  ).rejects.toMatchObject({ statusCode: 404 });
  await expect(service.remove(user, created.id)).rejects.toMatchObject({
    statusCode: 404,
  });
  await expect(
    service.create(user, {
      ...input,
      files: [{ filePath: "../outside", content: "unsafe" }],
    }),
  ).rejects.toMatchObject({ statusCode: 400 });
  expect(client.database.rows("skills")).toHaveLength(1);
});

it("imports files and workspace installation atomically, including installation failures", async () => {
  const { client, service } = await fixture();
  vi.mocked(importSkillFromUrl).mockResolvedValue({
    manifest: { name: "Imported", description: "Imported skill" },
    files: [
      { filePath: "README.md", content: "Readme", mimeType: "text/plain" },
    ],
    skillContent: "Imported instructions",
    sourceUrl: "https://github.com/example/skill",
  });
  const broken = createSkillService({
    createUserClient: () => client,
    viewerService: {
      ensureViewer: async () => ({ workspace: { id: "missing" } }),
    } as never,
  });
  await expect(
    broken.importUrl(user, "https://github.com/example/skill"),
  ).rejects.toMatchObject({ code: "skill_import_failed" });
  for (const table of ["skills", "skill_files", "workspace_skills"])
    expect(client.database.rows(table)).toEqual([]);
  const imported = await service.importUrl(
    user,
    "https://github.com/example/skill",
  );
  expect(imported.files).toHaveLength(1);
  expect(client.database.rows("workspace_skills")).toEqual([
    expect.objectContaining({
      workspace_id: LOCAL_WORKSPACE_ID,
      skill_id: imported.id,
    }),
  ]);
});
