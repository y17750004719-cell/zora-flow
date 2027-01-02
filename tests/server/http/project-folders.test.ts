import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { buildApp } from "../../../apps/server/src/app.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";

it("serves the folder endpoints and creates a canvas with folder assignment atomically", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-folder-http-"));
  const app = buildApp({ env: { dataRoot: root, providerConnections: [] } });
  const anon = buildApp({
    auth: { authenticate: async () => null },
    env: { dataRoot: root, providerConnections: [] },
  });
  const tree = "/api/workspace/project-tree";
  const folders = "/api/workspace/project-folders";
  try {
    const unauthorized = await anon.inject(tree);
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.headers["cache-control"]).toBe("no-store");
    expect((await app.inject(tree)).json().items).toEqual([]);
    await app.inject("/api/viewer");
    const post = await app.inject({
      method: "POST",
      url: folders,
      payload: { name: "  Drafts " },
    });
    expect(post.statusCode).toBe(201);
    expect(post.headers["cache-control"]).toBe("no-store");
    const { folder } = post.json();
    expect(folder.name).toBe("Drafts");
    const patch = await app.inject({
      method: "PATCH",
      url: `${folders}/${folder.id}`,
      payload: { name: "Active", collapsed: true },
    });
    expect(patch.json().folders[0]).toMatchObject({
      name: "Active",
      collapsed: true,
    });
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${folders}/reorder`,
          payload: { folderIds: [folder.id] },
        })
      ).statusCode,
    ).toBe(200);
    const invalid = await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name: "Rollback", folderId: randomUUID() },
    });
    expect(invalid.json().error.code).toBe("folder_not_found");
    expect((await app.inject(tree)).json().items).toEqual([]);
    const created = await app.inject({
      method: "POST",
      url: "/api/projects",
      payload: { name: "Canvas", folderId: folder.id },
    });
    expect(created.statusCode).toBe(201);
    const { project } = created.json();
    const itemKey = `canvas:${project.id}`;
    const item = (await app.inject(tree)).json().items[0];
    expect(item).toMatchObject({
      id: project.id,
      canvasId: project.primaryCanvas.id,
      key: itemKey,
      folderId: folder.id,
    });
    const wrongKey = await app.inject({
      method: "PUT",
      url: `${folders}/items/pin`,
      payload: { itemKey: `canvas:${project.primaryCanvas.id}`, pinned: true },
    });
    expect(wrongKey.statusCode).toBe(400);
    expect(wrongKey.json().error.code).toBe("project_not_found");
    const projectUrl = `/api/projects/${item.id}`;
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: projectUrl,
          payload: { name: "Renamed canvas" },
        })
      ).statusCode,
    ).toBe(204);
    expect((await app.inject(tree)).json().items[0].title).toBe(
      "Renamed canvas",
    );
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${folders}/items/pin`,
          payload: { itemKey, pinned: true },
        })
      ).json().items[0].pinned,
    ).toBe(true);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${folders}/items/move`,
          payload: { itemKey, folderId: null },
        })
      ).json().items[0].folderId,
    ).toBeNull();
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `${folders}/unfiled`,
          payload: { collapsed: true },
        })
      ).json().unfiledCollapsed,
    ).toBe(true);
    const adopt = (group: string) =>
      app.inject({
        method: "POST",
        url: `${folders}/adopt-unfiled`,
        payload: { group, name: "Inbox", pinned: true },
      });
    expect(await adopt("design")).toMatchObject({ statusCode: 200 });
    const adopted = await adopt("canvas");
    expect(adopted.statusCode).toBe(201);
    expect(adopted.headers["cache-control"]).toBe("no-store");
    expect(adopted.json()).toMatchObject({
      adoptedCount: 1,
      folder: { name: "Inbox", pinned: true },
      tree: { unfiledCollapsed: false },
    });
    expect((await adopt("canvas")).json()).toMatchObject({
      adoptedCount: 0,
      folder: null,
    });
    expect(
      (
        await app.inject({ method: "DELETE", url: `${folders}/${folder.id}` })
      ).json().folders,
    ).toHaveLength(1);
    expect(
      (await app.inject({ method: "DELETE", url: projectUrl })).statusCode,
    ).toBe(204);
    expect((await app.inject(tree)).json().items).toEqual([]);
  } finally {
    await anon.close();
    await app.close();
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});
