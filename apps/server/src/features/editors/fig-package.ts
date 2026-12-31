import { OPEN_PENCIL_MAX_FIG_BYTES } from "@zora/shared";
import sharp from "sharp";
import { type Entry, type ZipFile, fromBuffer } from "yauzl";

const canvasMagic = Buffer.from("fig-kiwi");
const maxThumbnailBytes = 8 * 1024 * 1024;
const maxUncompressedBytes = 512 * 1024 * 1024;
const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export class InvalidFigError extends Error {}

async function inspectZip<T>(
  bytes: Buffer,
  inspect: (zip: ZipFile, entries: Map<string, Entry>) => Promise<T>,
): Promise<T> {
  if (!bytes.length || bytes.length > OPEN_PENCIL_MAX_FIG_BYTES)
    throw new InvalidFigError("设计稿必须小于或等于 100 MB。");
  const zip = await new Promise<ZipFile>((resolve, reject) => {
    fromBuffer(
      bytes,
      { lazyEntries: true, strictFileNames: true },
      (error, file) => (error ? reject(error) : resolve(file)),
    );
  }).catch((error: unknown) => {
    throw new InvalidFigError("无法读取 .fig ZIP 结构。", { cause: error });
  });
  try {
    if (zip.entryCount > 5000)
      throw new InvalidFigError("设计稿包含超过 5000 个 ZIP 条目。");
    const entries = await new Promise<Map<string, Entry>>((resolve, reject) => {
      const result = new Map<string, Entry>();
      let uncompressedBytes = 0;
      zip.once("error", reject);
      zip.once("end", () => resolve(result));
      zip.on("entry", (entry: Entry) => {
        uncompressedBytes += entry.uncompressedSize;
        if (uncompressedBytes > maxUncompressedBytes) {
          reject(new InvalidFigError("设计稿 ZIP 解压总大小超过 512 MiB。"));
          return;
        }
        const name = entry.fileName;
        if (
          result.has(name) ||
          name.includes("\u0000") ||
          name.split("/").some((part) => part === ".") ||
          (entry.generalPurposeBitFlag & 1) !== 0 ||
          ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000
        ) {
          reject(new InvalidFigError("设计稿包含不安全的 ZIP 条目。"));
          return;
        }
        result.set(name, entry);
        zip.readEntry();
      });
      zip.readEntry();
    });
    return await inspect(zip, entries);
  } catch (error) {
    if (error instanceof InvalidFigError) throw error;
    throw new InvalidFigError("设计稿的 ZIP 内容无法读取。", { cause: error });
  } finally {
    zip.close();
  }
}

async function readEntry(zip: ZipFile, entry: Entry, limit: number) {
  const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) =>
      error ? reject(error) : resolve(stream),
    );
  });
  const chunks: Buffer[] = [];
  let remaining = limit;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk).subarray(0, remaining);
    chunks.push(bytes);
    remaining -= bytes.length;
    if (!remaining) break;
  }
  return Buffer.concat(chunks);
}

export async function validateFigBuffer(bytes: Buffer) {
  await inspectZip(bytes, async (zip, entries) => {
    const canvas = entries.get("canvas.fig") ?? entries.get("canvas");
    if (
      !canvas ||
      !(await readEntry(zip, canvas, canvasMagic.length)).equals(canvasMagic)
    )
      throw new InvalidFigError("设计稿缺少有效的 fig-kiwi 画布。");
  });
}

export async function extractFigThumbnailPng(bytes: Buffer) {
  const thumbnail = await inspectZip(bytes, async (zip, entries) => {
    const entry = entries.get("thumbnail.png");
    if (!entry) return null;
    if (entry.uncompressedSize > maxThumbnailBytes)
      throw new InvalidFigError("设计稿缩略图超过 8 MB。");
    return readEntry(zip, entry, maxThumbnailBytes + 1);
  });
  if (!thumbnail) return null;
  if (thumbnail.length > maxThumbnailBytes)
    throw new InvalidFigError("设计稿缩略图超过 8 MB。");
  if (!thumbnail.subarray(0, pngMagic.length).equals(pngMagic))
    throw new InvalidFigError("设计稿缩略图不是有效的 PNG。");
  const image = sharp(thumbnail, { limitInputPixels: 16_777_216 });
  const { width, height } = await image.metadata();
  if (!width || !height)
    throw new InvalidFigError("无法读取设计稿缩略图尺寸。");
  if (width <= 1 || height <= 1) return null;
  // Decode every scanline to reject truncated or corrupt PNG data.
  await image.raw().toBuffer();
  return thumbnail;
}
