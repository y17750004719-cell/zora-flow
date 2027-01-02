import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  OPEN_PENCIL_STANDALONE_SLUG,
  projectTreeItemSchema,
} from "@zora/shared";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  FileDatabase,
  tableRows,
} from "../../../../apps/server/src/database/file-store.js";
import { bootstrapViewer } from "../../../../apps/server/src/database/operations.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { createProjectFolderService } from "../../../../apps/server/src/features/projects/project-folder-service.js";

let root: string;
let database: FileDatabase;
let service: ReturnType<typeof createProjectFolderService>;
const user = LOCAL_USER_ID;
const studio = randomUUID();
const project = randomUUID();
const studioCanvas = randomUUID();
const canvas = randomUUID();
const fig = randomUUID();
const photo = randomUUID();
const embeddedFig = randomUUID();
const embeddedPhoto = randomUUID();

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zora-project-folders-"));
  database = new FileDatabase(root);
  service = createProjectFolderService(database);
  await database.transaction(
    (state) => {
      bootstrapViewer(state);
      const now = new Date().toISOString();
      for (const [id, slug] of [
        [project, "canvas"],
        [studio, OPEN_PENCIL_STANDALONE_SLUG],
      ]) {
        tableRows(state, "projects").push({
          id,
          name: slug,
          slug,
          workspace_id: LOCAL_WORKSPACE_ID,
          updated_at: now,
        });
      }
      for (const [id, projectId] of [
        [canvas, project],
        [studioCanvas, studio],
      ]) {
        tableRows(state, "canvases").push({
          id,
          project_id: projectId,
          canvas_type: "workflow",
          is_primary: true,
        });
      }
      for (const [id, projectId, appId] of [
        [fig, studio, "open-pencil"],
        [photo, studio, "photocraft"],
        [embeddedFig, project, "open-pencil"],
        [embeddedPhoto, project, "photocraft"],
      ]) {
        tableRows(state, "design_documents").push({
          id,
          project_id: projectId,
          app_id: appId,
          title: "Draft",
          workspace_id: LOCAL_WORKSPACE_ID,
          revision: 1,
          updated_at: now,
        });
      }
    },
    ["profiles", "workspaces", "projects", "canvases", "design_documents"],
  );
});

afterEach(async () => {
  closeSqlite(root);
  await rm(root, { recursive: true, force: true });
});

it("moves and pins only visible items, and deletion returns their references to unfiled", async () => {
  const { folder } = await service.create(user, "Projects");
  const keys = [
    `canvas:${project}`,
    `open-pencil:${fig}`,
    `photocraft:${photo}`,
    `open-pencil:${embeddedFig}`,
    `photocraft:${embeddedPhoto}`,
  ];
  const { items } = await service.getTree(user);
  expect(items.map((item) => item.key).sort()).toEqual(keys.sort());
  const canvasItem = items.find((item) => item.kind === "canvas");
  expect(canvasItem).toMatchObject({
    id: project,
    canvasId: canvas,
    key: `canvas:${project}`,
  });
  for (const item of items) {
    expect(item.key).toBe(`${item.kind}:${item.id}`);
    expect(
      projectTreeItemSchema.safeParse({
        ...item,
        key: `${item.kind}:${randomUUID()}`,
      }).success,
    ).toBe(false);
  }
  await Promise.all(keys.map((key) => service.move(user, key, folder.id)));
  expect(
    (await service.pin(user, `open-pencil:${fig}`, true)).items[0],
  ).toMatchObject({ key: `open-pencil:${fig}`, pinned: true });
  for (const key of [
    `open-pencil:${randomUUID()}`,
    `photocraft:${randomUUID()}`,
  ]) {
    const error = { code: "design_document_not_found", statusCode: 400 };
    await expect(service.move(user, key, folder.id)).rejects.toMatchObject(
      error,
    );
    await expect(service.pin(user, key, true)).rejects.toMatchObject(error);
  }
  expect(
    (await service.getTree(user)).items.map((item) => item.folderId),
  ).toEqual(Array(5).fill(folder.id));
  const before = ["projects", "canvases", "design_documents"].map((table) =>
    database.rows(table),
  );
  expect(
    (await service.remove(user, folder.id)).items.map((item) => item.folderId),
  ).toEqual(Array(5).fill(null));
  expect(
    ["projects", "canvases", "design_documents"].map((table) =>
      database.rows(table),
    ),
  ).toEqual(before);
});

it("filters stale references on read and prunes them on the next write", async () => {
  const { folder: first } = await service.create(user, "First");
  const { folder: second } = await service.create(user, "Second");
  const { folder: third } = await service.create(user, "Third");
  await service.move(user, `open-pencil:${fig}`, first.id);
  await service.pin(user, `open-pencil:${fig}`, true);
  await database.transaction(
    (state) => {
      const doc = state.design_documents?.find((row) => row.id === fig);
      if (!doc) throw new Error("Missing draft");
      doc.deleted_at = new Date().toISOString();
    },
    ["design_documents"],
  );
  const settings = () =>
    database.rows("workspace_settings")[0]?.project_folders;
  expect(
    (await service.getTree(user)).items.some((item) => item.id === fig),
  ).toBe(false);
  expect(settings()).toMatchObject({
    itemFolderMap: { [`open-pencil:${fig}`]: first.id },
    pinnedItems: [`open-pencil:${fig}`],
  });
  await service.update(user, first.id, { pinned: true });
  await expect(
    service.reorder(user, [first.id, second.id]),
  ).rejects.toMatchObject({ statusCode: 400 });
  await expect(
    service.reorder(user, [second.id, second.id]),
  ).rejects.toMatchObject({ statusCode: 400 });
  await expect(service.reorder(user, [randomUUID()])).rejects.toMatchObject({
    statusCode: 400,
  });
  expect(
    (await service.reorder(user, [third.id, second.id])).folders.map(
      (folder) => folder.id,
    ),
  ).toEqual([first.id, third.id, second.id]);
  expect(settings()).toMatchObject({ itemFolderMap: {}, pinnedItems: [] });
});

it("accepts 100 folders and rejects the next creation without changing stored settings", async () => {
  for (let index = 1; index <= 100; index++)
    await service.create(user, `Folder ${index}`);
  const before = database.rows("workspace_settings");
  await expect(service.create(user, "Folder 101")).rejects.toMatchObject({
    code: "folder_limit_reached",
    statusCode: 409,
  });
  await expect(
    service.adoptUnfiled(user, "canvas", "Inbox", false),
  ).rejects.toMatchObject({ statusCode: 409 });
  expect((await service.getTree(user)).folders).toHaveLength(100);
  expect(database.rows("workspace_settings")).toEqual(before);
});

it("adopts only the selected inbox atomically and leaves the other collapse preference alone", async () => {
  await service.setUnfiled(user, true);
  await service.setUnfiled(user, true, "design");
  const [first, second] = await Promise.all([
    service.adoptUnfiled(user, "design", "Designs", true),
    service.adoptUnfiled(user, "design", "Another folder", false),
  ]);
  expect(first).toMatchObject({
    adoptedCount: 4,
    folder: { name: "Designs", pinned: true },
    tree: { unfiledCollapsed: true, designUnfiledCollapsed: false },
  });
  expect(
    first.tree.items.filter((item) => item.folderId === first.folder?.id),
  ).toHaveLength(4);
  expect(
    first.tree.items.find((item) => item.kind === "canvas")?.folderId,
  ).toBeNull();
  expect(second).toMatchObject({ adoptedCount: 0, folder: null });
  expect(second.tree.folders).toHaveLength(1);
});
