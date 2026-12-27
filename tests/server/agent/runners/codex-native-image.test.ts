import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StreamEvent } from "@zora/shared";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { readExternalGeneratedImage } from "../../../../apps/server/src/agent/external-generated-image-ingestor.js";
import { createNativeImageEvents } from "../../../../apps/server/src/agent/runners/codex/native-image-events.js";

it("reads only bounded raster files in the thread directory or valid base64", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "native-image-")));
  try {
    const dir = join(root, "generated_images", "thread");
    await mkdir(dir, { recursive: true });
    const png = await sharp({
      create: { width: 2, height: 3, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const file = join(dir, "image.png");
    await writeFile(file, png);
    expect(
      await readExternalGeneratedImage(root, "thread", { savedPath: file }),
    ).toMatchObject({ width: 2, height: 3, mimeType: "image/png" });
    const ingest = vi.fn(async () => ({ canvasNodeId: "node" }));
    const lifecycle = createNativeImageEvents({
      runId: "run",
      home: root,
      threadId: () => "thread",
      signal: new AbortController().signal,
      ingest,
      emit: () => {},
    });
    lifecycle.handle("item/completed", {
      item: { type: "imageGeneration", id: "one", saved_path: file },
    });
    await lifecycle.settle("interrupted");
    expect(ingest).toHaveBeenCalledOnce();
    expect(
      await readExternalGeneratedImage(root, "thread", {
        result: png.toString("base64"),
      }),
    ).toMatchObject({ width: 2 });
    expect(
      await readExternalGeneratedImage(root, "thread", {
        result: `data:image/png;base64,${png.toString("base64")}`,
      }),
    ).toMatchObject({ height: 3 });
    await symlink(file, join(dir, "link.png"));
    await symlink(dir, join(root, "generated_images", "alias"));
    await expect(
      readExternalGeneratedImage(root, "alias", {
        savedPath: join(root, "generated_images", "alias", "image.png"),
      }),
    ).rejects.toThrow();
    for (const savedPath of [
      join(dir, "link.png"),
      dir,
      join(root, "image.png"),
      `${dir}/../thread/image.png`,
    ])
      await expect(
        readExternalGeneratedImage(root, "thread", { savedPath }),
      ).rejects.toThrow();
    await expect(
      readExternalGeneratedImage(root, "../thread", { savedPath: file }),
    ).rejects.toThrow();
    await expect(
      readExternalGeneratedImage(root, "thread", { result: "!!!" }),
    ).rejects.toThrow();
    await expect(
      readExternalGeneratedImage(root, "thread", {
        result: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg"/>',
        ).toString("base64"),
      }),
    ).rejects.toThrow();
    await writeFile(join(dir, "large.png"), Buffer.alloc(25 * 1024 * 1024 + 1));
    await expect(
      readExternalGeneratedImage(root, "thread", {
        savedPath: join(dir, "large.png"),
      }),
    ).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("uses the original prompt when Codex omits a revised prompt", () => {
  const events: StreamEvent[] = [];
  const lifecycle = createNativeImageEvents({
    runId: "run",
    home: "/unused",
    threadId: () => undefined,
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
  });
  lifecycle.handle("item/started", {
    item: {
      type: "imageGeneration",
      id: "one",
      originalPrompt: "a quiet mountain lake",
    },
  });
  expect(events[0]).toMatchObject({
    input: { title: "a quiet mountain lake", model: "codex/native-image" },
  });
});

it("waits for ingestion, emits a card and sync, and closes failed or canceled entries", async () => {
  const png = await sharp({
    create: { width: 2, height: 3, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  const events: StreamEvent[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ingest = vi.fn(async () => {
    await gate;
    return {
      assetId: "asset",
      canvasNodeId: "node",
      imageUrl: "http://localhost/image",
      width: 2,
      height: 3,
      mimeType: "image/png",
    };
  });
  const controller = new AbortController();
  const lifecycle = createNativeImageEvents({
    runId: "run",
    home: "/unused",
    threadId: () => "thread",
    signal: controller.signal,
    ingest,
    emit: (event) => events.push(event),
  });
  lifecycle.handle("item/started", {
    item: {
      type: "imageGeneration",
      id: "one",
      revisedPrompt: "a cat in the garden",
    },
  });
  expect(events[0]).toMatchObject({
    input: { title: "a cat in the garden", model: "codex/native-image" },
  });
  lifecycle.handle("item/completed", {
    item: {
      type: "imageGeneration",
      id: "one",
      revisedPrompt: "a cat in the garden",
      result: png.toString("base64"),
    },
  });
  let settled = false;
  const waiting = lifecycle.settle("interrupted").then(() => {
    settled = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(settled).toBe(false);
  release();
  await waiting;
  expect(events.map((event) => event.type)).toEqual([
    "tool.started",
    "tool.completed",
    "canvas.sync",
  ]);
  expect(events[1]).toMatchObject({
    artifacts: [{ assetId: "asset", width: 2, height: 3 }],
    output: {
      source: "Codex CLI",
      revisedPrompt: "a cat in the garden",
      canvasNodeId: "node",
    },
  });
  lifecycle.handle("item/completed", {
    item: {
      type: "imageGeneration",
      id: "two",
      failure: {
        type: "usageLimitExceeded",
        limitId: "images",
        resetsAt: null,
      },
    },
  });
  await lifecycle.settle("interrupted");
  expect(events.at(-1)).toMatchObject({
    output: { error: expect.stringContaining("images") },
  });
  lifecycle.handle("item/started", {
    item: { type: "imageGeneration", id: "three" },
  });
  controller.abort();
  lifecycle.cancel();
  expect(events.at(-1)).toMatchObject({
    output: { error: expect.stringContaining("取消") },
  });
});

it("rejects unexpected native images when the policy disables them", async () => {
  const ingest = vi.fn();
  const events: StreamEvent[] = [];
  const lifecycle = createNativeImageEvents({
    runId: "run",
    home: "/unused",
    threadId: () => "thread",
    signal: new AbortController().signal,
    enabled: false,
    ingest,
    emit: (event) => events.push(event),
  });
  lifecycle.handle("item/completed", {
    item: { type: "imageGeneration", id: "one", result: "eA==" },
  });
  await lifecycle.settle("interrupted");
  expect(ingest).not.toHaveBeenCalled();
  expect(events.at(-1)).toMatchObject({
    type: "tool.completed",
    output: { error: expect.any(String) },
  });
});
