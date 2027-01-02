import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "@zora/shared";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { type Entry, ZipFile } from "yauzl";
import { buildApp } from "../../apps/server/src/app.js";
import { closeSqlite } from "../../apps/server/src/database/sqlite-connection.js";
import { createTrashService } from "../../apps/server/src/features/cleanup/trash-service.js";
import {
  extractFigThumbnailPng,
  validateFigBuffer,
} from "../../apps/server/src/features/editors/fig-package.js";
import { createOpenPencilDocumentService } from "../../apps/server/src/features/editors/open-pencil-document-service.js";
import { unavailableOpenPencil } from "../../apps/server/src/features/editors/open-pencil-static-server.js";
import { createLocalClient } from "../../apps/server/src/local-client.js";
import { localAssetPath } from "../../apps/server/src/storage/local-assets.js";

const integration = fileURLToPath(
  new URL("../../integrations/open-pencil/", import.meta.url),
);
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "zora-design-document-"));
  roots.push(root);
  const client = createLocalClient({
    dataRoot: root,
    localStorageRoot: join(root, "storage"),
    port: 43131,
  });
  await client.operation("bootstrap_local_viewer");
  const created = await client.operation("create_project_with_canvas_local", {
    p_user_id: LOCAL_USER_ID,
    p_workspace_id: LOCAL_WORKSPACE_ID,
    p_name: "Design test",
    p_slug: "design-test",
    p_canvas_name: "Main Canvas",
  });
  if (created.error) throw new Error(created.error.message);
  const { project } = created.data as { project: { id: string } };
  const warn = vi.fn();
  const service = createOpenPencilDocumentService(
    client.database,
    integration,
    warn,
  );
  const source = async (id: string) => {
    const { stream } = await service.openDocumentSource(LOCAL_USER_ID, id);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  };
  return { root, client, service, projectId: project.id, source, warn };
}

function zip(entries: Record<string, Buffer>) {
  const local: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of Object.entries(entries)) {
    const filename = Buffer.from(path);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(content), 14);
    header.writeUInt32LE(content.length, 18);
    header.writeUInt32LE(content.length, 22);
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, content);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    directory.push(central, filename);
    offset += header.length + filename.length + content.length;
  }
  const footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50, 0);
  footer.writeUInt16LE(directory.length / 2, 8);
  footer.writeUInt16LE(directory.length / 2, 10);
  footer.writeUInt32LE(Buffer.concat(directory).length, 12);
  footer.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...directory, footer]);
}

const fig = (name: string, png?: Buffer) =>
  zip({
    "canvas.fig": Buffer.from(`fig-kiwi${name}`),
    ...(png ? { "thumbnail.png": png } : {}),
  });
const image = (background: string) =>
  sharp({ create: { width: 4, height: 5, channels: 3, background } })
    .png()
    .toBuffer();

it("validates the checked-in blank source, removes its placeholder and rejects invalid packages", async () => {
  const blank = await readFile(
    join(integration, "templates", "blank-v0.19.0.fig"),
  );
  expect(blank).toHaveLength(32780);
  await expect(validateFigBuffer(blank)).resolves.toBeUndefined();
  await expect(extractFigThumbnailPng(blank)).resolves.toBeNull();
  await expect(validateFigBuffer(Buffer.from("invalid"))).rejects.toThrow(
    "ZIP",
  );
  await expect(
    validateFigBuffer(zip({ "canvas.fig": Buffer.from("invalid") })),
  ).rejects.toThrow("fig-kiwi");
  await expect(
    validateFigBuffer(zip({ "../canvas.fig": Buffer.from("fig-kiwi") })),
  ).rejects.toThrow("ZIP");
});

it("checks actual thumbnail stream length before PNG validation", async () => {
  const png = await image("red");
  const oversized = Buffer.concat([png, Buffer.alloc(8 * 1024 * 1024)]);
  vi.spyOn(ZipFile.prototype, "openReadStream").mockImplementationOnce(
    (_entry, callback) => callback(null, Readable.from([oversized])),
  );
  await expect(
    extractFigThumbnailPng(fig("small header", png)),
  ).rejects.toThrow("设计稿缩略图超过 8 MB");
});

it("caps the sum of uncompressed entry sizes", async () => {
  const emit = ZipFile.prototype.emit;
  vi.spyOn(ZipFile.prototype, "emit").mockImplementation(function (
    this: ZipFile,
    event: string | symbol,
    ...args: unknown[]
  ) {
    if (event === "entry") {
      const entry = args[0] as Entry;
      entry.uncompressedSize = 256 * 1024 * 1024 + 1;
    }
    return emit.call(this, event, ...args);
  });
  await expect(
    validateFigBuffer(
      zip({
        "canvas.fig": Buffer.from("fig-kiwi"),
        "meta.json": Buffer.from("{}"),
      }),
    ),
  ).rejects.toThrow("解压总大小超过 512 MiB");
});

it("serializes revisions, replays the last commit, protects project ownership and keeps source bytes", async () => {
  const { client, service, projectId, source, warn } = await fixture();
  const doc = await service.createBlankDocument(LOCAL_USER_ID, projectId);
  const studio = client.database
    .rows("projects")
    .find((project) => project.slug === "open-pencil-studio");
  expect(studio?.id).not.toBe(projectId);
  expect(doc).toMatchObject({
    projectId: studio?.id,
    revision: 1,
    previewAssetId: null,
    previewRevision: 1,
  });
  expect(() => service.getDocument(randomUUID(), doc.id)).toThrow("找不到");
  const savedBytes = fig("Version 2", await image("red"));
  const commit = { baseRevision: 1, commitId: randomUUID() };
  const [saved, stale] = await Promise.allSettled([
    service.saveDocumentSource(LOCAL_USER_ID, doc.id, commit, savedBytes),
    service.saveDocumentSource(
      LOCAL_USER_ID,
      doc.id,
      { ...commit, commitId: randomUUID() },
      fig("Stale"),
    ),
  ]);
  expect(saved).toMatchObject({ status: "fulfilled", value: { revision: 2 } });
  expect(stale).toMatchObject({
    status: "rejected",
    reason: { statusCode: 409, currentRevision: 2 },
  });
  await expect(
    service.saveDocumentSource(LOCAL_USER_ID, doc.id, commit, savedBytes),
  ).resolves.toMatchObject({ revision: 2 });
  expect(await source(doc.id)).toEqual(savedBytes);
  await vi.waitFor(() =>
    expect(service.getDocument(LOCAL_USER_ID, doc.id)).toMatchObject({
      previewRevision: 2,
      previewAssetId: expect.any(String),
    }),
  );
  const copied = await service.duplicateAsCopy(
    LOCAL_USER_ID,
    doc.id,
    fig("Copy"),
  );
  expect(copied).toMatchObject({
    projectId: doc.projectId,
    revision: 1,
    previewAssetId: null,
    title: "未命名设计稿（副本）",
  });
  expect(copied.id).not.toBe(doc.id);
  expect(await source(doc.id)).toEqual(savedBytes);
  expect(warn).not.toHaveBeenCalled();
});

it("keeps only the same-revision preview and protects both current assets through trash and restore", async () => {
  const { client, service, projectId, source } = await fixture();
  const red = await image("red");
  const blue = await image("blue");
  const doc = await service.importFigDocument(
    LOCAL_USER_ID,
    projectId,
    "Import",
    fig("v1", red),
  );
  expect(doc.previewAssetId).toBeTruthy();
  const currentBytes = fig("v3", blue);
  const v2 = service.saveDocumentSource(
    LOCAL_USER_ID,
    doc.id,
    { baseRevision: 1, commitId: randomUUID() },
    fig("v2", red),
  );
  const v3 = service.saveDocumentSource(
    LOCAL_USER_ID,
    doc.id,
    { baseRevision: 2, commitId: randomUUID() },
    currentBytes,
  );
  await Promise.all([v2, v3]);
  await vi.waitFor(() =>
    expect(service.getDocument(LOCAL_USER_ID, doc.id).previewRevision).toBe(3),
  );
  const latest = service.getDocument(LOCAL_USER_ID, doc.id);
  expect(latest.previewAssetId).not.toBe(doc.previewAssetId);
  const references = client.database
    .rows("asset_references")
    .filter(
      (row) =>
        row.reference_type === "design_document" &&
        row.reference_id === latest.id,
    );
  expect(references.map((row) => row.asset_id)).toEqual(
    expect.arrayContaining([latest.sourceAssetId, latest.previewAssetId]),
  );
  expect(
    client.database.rows("asset_objects", [doc.sourceAssetId])[0]?.orphaned_at,
  ).toBeTruthy();
  const trash = createTrashService(client);
  const previewObject = client.database.rows("asset_objects", [
    latest.previewAssetId ?? "",
  ])[0];
  const preview = localAssetPath(
    client.database.storageRoot,
    String(previewObject?.bucket),
    String(previewObject?.object_path),
  );
  expect(await readFile(preview)).toEqual(blue);
  await expect(trash.deleteAsset(latest.sourceAssetId)).rejects.toThrow();
  await trash.delete("projects", projectId);
  expect(service.getDocument(LOCAL_USER_ID, doc.id)).toEqual(latest);
  await trash.restore("projects", projectId);
  expect(await source(doc.id)).toEqual(currentBytes);
  expect(await readFile(preview)).toEqual(blue);
  await trash.delete("projects", projectId, true);
  expect(service.getDocument(LOCAL_USER_ID, doc.id)).toEqual(latest);
  expect(await source(doc.id)).toEqual(currentBytes);
  expect(await readFile(preview)).toEqual(blue);
});

it("keeps disabled OpenPencil source and preview endpoints readable through cleanup", async () => {
  const { root, client, service, projectId } = await fixture();
  const cover = await image("blue");
  const bytes = fig("disabled", cover);
  const doc = await service.importFigDocument(
    LOCAL_USER_ID,
    projectId,
    "已保存的设计稿",
    bytes,
  );
  const app = buildApp({
    env: {
      dataRoot: root,
      localStorageRoot: client.localStorageRoot,
      openPencilRoot: integration,
      providerConnections: [],
    },
    openPencilStatus: unavailableOpenPencil("disabled"),
  });
  try {
    await createTrashService(client).cleanup(Date.now() + 3 * 86_400_000);
    expect(
      (await app.inject("/api/editors/open-pencil/status")).json(),
    ).toMatchObject({ reason: "disabled", enabled: false });
    expect(
      (await app.inject(`/api/design-documents/${doc.id}`)).statusCode,
    ).toBe(200);
    expect(
      (await app.inject(`/api/design-documents/${doc.id}/source`)).rawPayload,
    ).toEqual(bytes);
    const preview = await app.inject(`/api/assets/${doc.previewAssetId}`);
    expect(preview.statusCode).toBe(200);
    expect(preview.rawPayload).toEqual(cover);
  } finally {
    await app.close();
  }
});
