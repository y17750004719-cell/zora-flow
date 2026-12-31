import { crc32 } from "node:zlib";
import {
  PHOTOCRAFT_MAX_PREVIEW_BYTES,
  PHOTOCRAFT_MAX_PROJECT_BYTES,
} from "@zora/shared";
import sharp from "sharp";
import { type Entry, type ZipFile, fromBuffer } from "yauzl";
import { z } from "zod";

const maxUncompressedBytes = 512 * 1024 * 1024;
const maxManifestBytes = 32 * 1024 * 1024;
const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const manifestSchema = z.object({
  format_version: z.number().int().positive(),
  document: z.object({
    layers: z.array(z.unknown()),
    size: z.object({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    }),
  }),
});

export class InvalidPhotoCraftPackageError extends Error {}

export async function validatePhotoCraftPackage(
  project: Buffer,
  preview: Buffer,
) {
  if (!preview.length || preview.length > PHOTOCRAFT_MAX_PREVIEW_BYTES)
    throw new InvalidPhotoCraftPackageError("预览 PNG 不能超过 8 MiB。");
  if (!preview.subarray(0, pngMagic.length).equals(pngMagic))
    throw new InvalidPhotoCraftPackageError("预览必须为 PNG。");
  if (!project.length || project.length > PHOTOCRAFT_MAX_PROJECT_BYTES)
    throw new InvalidPhotoCraftPackageError(
      "PhotoCraft 源稿不能超过 100 MiB。",
    );

  try {
    const zip = await new Promise<ZipFile>((resolve, reject) => {
      fromBuffer(
        project,
        { lazyEntries: true, strictFileNames: true },
        (error, file) => (error ? reject(error) : resolve(file)),
      );
    });
    let dimensions: { width: number; height: number } | undefined;
    try {
      const entries = new Map<string, Entry>();
      let total = 0;
      await new Promise<void>((resolve, reject) => {
        zip.once("error", reject);
        zip.once("end", resolve);
        zip.on("entry", (entry: Entry) => {
          total += entry.uncompressedSize;
          const name = entry.fileName;
          const key = name.normalize("NFC").toLowerCase();
          const kind = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (
            total > maxUncompressedBytes ||
            zip.entryCount > 50_000 ||
            entries.has(key) ||
            name
              .split("/")
              .some((part) => !part || part === "." || part === "..") ||
            /[\\:\p{Cc}]/u.test(name) ||
            (kind !== 0 && kind !== 0o100000) ||
            entry.generalPurposeBitFlag & 1 ||
            ![0, 8].includes(entry.compressionMethod)
          ) {
            reject(
              new InvalidPhotoCraftPackageError(
                "PhotoCraft ZIP 条目不安全或超出大小限制。",
              ),
            );
            return;
          }
          entries.set(key, entry);
          zip.readEntry();
        });
        zip.readEntry();
      });
      const manifest = entries.get("manifest.json");
      if (
        manifest?.fileName !== "manifest.json" ||
        manifest.uncompressedSize > maxManifestBytes
      )
        throw new InvalidPhotoCraftPackageError(
          "PhotoCraft 工程清单缺失或过大。",
        );
      // Decode every entry so invalid local headers and size mismatches cannot be persisted.
      for (const entry of entries.values()) {
        const stream = await new Promise<NodeJS.ReadableStream>(
          (resolve, reject) => {
            zip.openReadStream(entry, (error, stream) =>
              error ? reject(error) : resolve(stream),
            );
          },
        );
        const chunks: Buffer[] = [];
        let checksum = 0;
        for await (const value of stream) {
          const chunk = Buffer.from(value);
          checksum = crc32(chunk, checksum);
          if (entry === manifest) chunks.push(chunk);
        }
        if (checksum !== entry.crc32)
          throw new InvalidPhotoCraftPackageError(
            "PhotoCraft ZIP 条目校验失败。",
          );
        if (entry === manifest)
          dimensions = manifestSchema.parse(
            JSON.parse(Buffer.concat(chunks).toString("utf8")),
          ).document.size;
      }
    } finally {
      zip.close();
    }
    const image = sharp(preview, { limitInputPixels: 16_777_216 });
    const { info } = await image
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.width !== dimensions?.width || info.height !== dimensions.height)
      throw new InvalidPhotoCraftPackageError(
        "预览尺寸与 PhotoCraft 源稿不一致。",
      );
  } catch (error) {
    if (error instanceof InvalidPhotoCraftPackageError) throw error;
    throw new InvalidPhotoCraftPackageError(
      "无法读取 PhotoCraft 工程或 PNG 预览。",
      { cause: error },
    );
  }
}
