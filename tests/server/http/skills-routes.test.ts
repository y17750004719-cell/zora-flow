import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import type * as skillImportModule from "../../../apps/server/src/features/skills/skill-import-service.js";
import { createSkillService } from "../../../apps/server/src/features/skills/skill-service.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";
import { createFastifyFixture } from "../helpers/fastify-fixture.js";

import { importSkillFromUrl } from "../../../apps/server/src/features/skills/skill-import-service.js";
import { registerSkillRoutes } from "../../../apps/server/src/http/skills.js";

vi.mock(
  "../../../apps/server/src/features/skills/skill-import-service.js",
  async (original) => ({
    ...(await original<typeof skillImportModule>()),
    importSkillFromUrl: vi.fn(),
  }),
);

const user = {
  accessToken: "token",
  email: "maker@example.com",
  id: "00000000-0000-0000-0000-000000000002",
};
const workspace = {
  id: "00000000-0000-0000-0000-000000000003",
  name: "Maker",
  ownerUserId: user.id,
  type: "personal",
};
const timestamp = "2026-10-18T00:00:00.000Z";
const skill = {
  author: "Maker",
  category: "custom",
  created_at: timestamp,
  created_by: user.id,
  description: "A skill",
  icon_name: null,
  id: "skill-1",
  is_featured: true,
  license: "MIT",
  metadata: { source: "test" },
  name: "Demo Skill",
  package_name: null,
  slug: "demo-skill",
  source: "user",
  source_url: null,
  skill_content: "Do useful work",
  updated_at: timestamp,
  version: "1.0.0",
};
const file = {
  content: "print('ok')",
  created_at: timestamp,
  file_path: "scripts/demo.py",
  id: "file-1",
  mime_type: "text/x-python",
  skill_id: skill.id,
  updated_at: timestamp,
};

describe("skill HTTP routes", () => {
  const fastify = createFastifyFixture();
  const roots: string[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await fastify.close();
    for (const root of roots.splice(0)) {
      closeSqlite(root);
      await rm(root, { recursive: true, force: true });
    }
  });

  async function setup() {
    const app = fastify.open();
    const root = await mkdtemp(join(tmpdir(), "zora-skill-http-"));
    roots.push(root);
    const client = createLocalClient({
      dataRoot: root,
      localStorageRoot: join(root, "storage"),
      port: 3001,
    });
    await client.database.transaction((state) => {
      state.profiles = [{ id: user.id }];
      state.workspaces = [
        {
          id: workspace.id,
          name: workspace.name,
          owner_user_id: user.id,
          type: "personal",
        },
      ];
      state.skills = [skill];
      state.skill_files = [file];
    });
    registerSkillRoutes(app, {
      auth: { authenticate: vi.fn(async () => user) } as never,
      skillService: createSkillService({
        createUserClient: () => client,
        viewerService: {
          ensureViewer: vi.fn(async () => ({
            membership: {
              role: "owner",
              userId: user.id,
              workspaceId: workspace.id,
            },
            profile: { id: user.id },
            workspace,
          })),
        } as never,
      }),
    });
    return { app, client };
  }

  it("serves catalog, detail, files, create, update, and delete flows", async () => {
    const { app, client } = await setup();

    expect(
      (await app.inject({ method: "GET", url: "/api/skills" })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: `/api/skills/${skill.id}` }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/skills/${skill.id}/files`,
        })
      ).statusCode,
    ).toBe(200);

    const created = await app.inject({
      method: "POST",
      url: "/api/skills",
      payload: {
        category: "custom",
        description: "Created skill",
        files: [{ content: "hello", filePath: "README.md" }],
        name: "Created Skill",
        skillContent: "Create something",
      },
    });
    expect(created.statusCode).toBe(201);

    const updated = await app.inject({
      method: "PUT",
      url: `/api/skills/${skill.id}`,
      payload: { description: "Updated skill" },
    });
    expect(updated.statusCode).toBe(200);

    const deleted = await app.inject({
      method: "DELETE",
      url: `/api/skills/${skill.id}`,
    });
    expect(deleted.statusCode).toBe(204);
    expect(
      client.database.rows("skills").some((row) => row.id === skill.id),
    ).toBe(false);
  });

  it("imports a skill and manages workspace installation state", async () => {
    vi.mocked(importSkillFromUrl).mockResolvedValue({
      files: [
        {
          content: file.content,
          filePath: file.file_path,
          mimeType: file.mime_type,
        },
      ],
      manifest: {
        author: skill.author,
        description: skill.description,
        license: skill.license,
        metadata: skill.metadata,
        name: skill.name,
        version: skill.version,
      },
      skillContent: skill.skill_content,
      sourceUrl: "https://github.com/example/demo",
    });
    const { app } = await setup();

    const imported = await app.inject({
      method: "POST",
      url: "/api/skills/import",
      payload: { url: "https://github.com/example/demo" },
    });
    expect(imported.statusCode).toBe(201);

    expect(
      (await app.inject({ method: "GET", url: "/api/workspaces/skills" }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/workspaces/skills",
          payload: { skillId: skill.id },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/workspaces/skills/${skill.id}`,
          payload: { enabled: false },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/workspaces/skills/${skill.id}`,
        })
      ).statusCode,
    ).toBe(204);
  });

  it("leaves all skill tables unchanged after a real import exceeds its budget", async () => {
    const { app, client } = await setup();
    const { importSkillFromUrl: performImport } = await vi.importActual<
      typeof skillImportModule
    >("../../../apps/server/src/features/skills/skill-import-service.js");
    vi.mocked(importSkillFromUrl).mockImplementationOnce(performImport);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json([
          {
            name: "SKILL.md",
            type: "file",
            path: "SKILL.md",
            size: 60,
            download_url: "https://raw.test/manifest",
          },
          { name: "scripts", type: "dir", path: "scripts", size: 0 },
        ]),
      )
      .mockResolvedValueOnce(
        new Response("---\nname: partial\ndescription: Fixture\n---\ntext"),
      )
      .mockResolvedValueOnce(
        Response.json([
          {
            name: "small.txt",
            type: "file",
            path: "scripts/small.txt",
            size: 5,
            download_url: "https://raw.test/small",
          },
          {
            name: "large.txt",
            type: "file",
            path: "scripts/large.txt",
            size: 5,
            download_url: "https://raw.test/large",
          },
        ]),
      )
      .mockResolvedValueOnce(new Response("small"))
      .mockResolvedValueOnce(new Response(new Uint8Array(2 * 1024 * 1024 + 1)));
    const tables = ["skills", "skill_files", "workspace_skills"];
    const before = tables.map((table) => client.database.rows(table));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/skills/import",
        payload: { url: "https://github.com/acme/demo" },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe("import_budget_exceeded");
      expect(fetchMock).toHaveBeenCalledTimes(5);
      expect(tables.map((table) => client.database.rows(table))).toEqual(
        before,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("returns validation and authentication errors", async () => {
    const { app } = await setup();
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/skills",
          payload: { name: "" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/workspaces/skills",
          payload: {},
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/workspaces/skills/${skill.id}`,
          payload: { enabled: "yes" },
        })
      ).statusCode,
    ).toBe(400);

    const unauthorized = fastify.open();
    registerSkillRoutes(unauthorized, {
      auth: { authenticate: vi.fn(async () => null) } as never,
      skillService: {} as never,
    });
    expect(
      (await unauthorized.inject({ method: "GET", url: "/api/skills" }))
        .statusCode,
    ).toBe(401);
  });
});
