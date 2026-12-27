// Adapted from stablyai/orca (MIT), src/main/avatar-generation/avatar-image-file-read.ts, commit 8fd66e8.
// Copyright (c) 2026 Lovecast Inc.
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import sharp from "sharp";
import { AGENT_IMAGE_PIXEL_LIMIT } from "./image-limits.js";

const MAX_BYTES = 25 * 1024 * 1024;

export async function readExternalGeneratedImage(
  home: string,
  threadId: string,
  source: { savedPath?: string | undefined; result?: string | undefined },
) {
  const root = source.savedPath
    ? join(await realpath(resolve(home)), "generated_images")
    : join(resolve(home), "generated_images");
  return readGeneratedImage(root, threadId, source);
}

export async function readGeneratedImage(
  root: string,
  threadId: string,
  source: { savedPath?: string | undefined; result?: string | undefined },
) {
  let buffer: Buffer;
  let declaredMime: string | undefined;
  if (source.savedPath) {
    if (
      !threadId ||
      basename(threadId) !== threadId ||
      threadId === "." ||
      threadId === ".."
    )
      throw new Error("Invalid image thread ID.");
    const resolvedRoot = resolve(root);
    const directory = join(resolvedRoot, threadId);
    const path = source.savedPath;
    if (
      !path.startsWith("/") ||
      dirname(path) !== directory ||
      basename(path) === "." ||
      basename(path) === ".."
    )
      throw new Error("Image path is outside the generated images directory.");
    const directories = [];
    for (const dir of [resolvedRoot, directory]) {
      const stat = await lstat(dir);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        (await realpath(dir)) !== dir
      )
        throw new Error("Invalid generated images directory.");
      directories.push({ dir, stat });
    }
    const before = await lstat(path);
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.size > MAX_BYTES ||
      before.size === 0 ||
      (await realpath(path)) !== path
    )
      throw new Error("Invalid generated image file.");
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.dev !== before.dev ||
        stat.ino !== before.ino ||
        stat.size !== before.size
      )
        throw new Error("Generated image changed while opening.");
      buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== stat.size)
        throw new Error("Invalid generated image size.");
      const after = await file.stat();
      if (
        after.size !== stat.size ||
        after.mtimeMs !== stat.mtimeMs ||
        after.ctimeMs !== stat.ctimeMs
      )
        throw new Error("Generated image changed while reading.");
      for (const entry of directories) {
        const current = await lstat(entry.dir);
        if (
          !current.isDirectory() ||
          current.isSymbolicLink() ||
          current.dev !== entry.stat.dev ||
          current.ino !== entry.stat.ino ||
          (await realpath(entry.dir)) !== entry.dir
        )
          throw new Error("Generated images directory changed while reading.");
      }
      buffer = buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  } else {
    const raw = source.result ?? "";
    declaredMime = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(raw)?.[1];
    const data = raw.startsWith("data:")
      ? /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]*={0,2})$/.exec(
          raw,
        )?.[1]
      : raw;
    if (
      !data ||
      data.length > Math.ceil(MAX_BYTES / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
        data,
      )
    )
      throw new Error("Invalid generated image data.");
    buffer = Buffer.from(data, "base64");
    if (
      !buffer.length ||
      buffer.length > MAX_BYTES ||
      buffer.toString("base64") !== data
    )
      throw new Error("Invalid generated image size.");
  }
  const metadata = await sharp(buffer, {
    limitInputPixels: AGENT_IMAGE_PIXEL_LIMIT,
  }).metadata();
  const mimeType =
    metadata.format === "png"
      ? "image/png"
      : metadata.format === "jpeg"
        ? "image/jpeg"
        : metadata.format === "webp"
          ? "image/webp"
          : undefined;
  if (
    !mimeType ||
    (declaredMime !== undefined && declaredMime !== mimeType) ||
    !metadata.width ||
    !metadata.height ||
    metadata.width * metadata.height > AGENT_IMAGE_PIXEL_LIMIT ||
    (metadata.pages ?? 1) > 1
  )
    throw new Error("Unsupported generated image.");
  await sharp(buffer, { limitInputPixels: AGENT_IMAGE_PIXEL_LIMIT }).stats();
  return { buffer, mimeType, width: metadata.width, height: metadata.height };
}
