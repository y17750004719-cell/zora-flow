import { fileTypeFromBuffer } from "file-type";

export const ALLOWED_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/svg+xml",
  "image/avif",
] as const;
export const RASTER_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
] as const;
export async function detectRasterImageMimeType(
  buffer: Buffer,
): Promise<string | null> {
  const detected = await detectImageMimeType(buffer, RASTER_IMAGE_MIME_TYPES);
  return detected &&
    detected !== "image/svg+xml" &&
    RASTER_IMAGE_MIME_TYPES.includes(
      detected as (typeof RASTER_IMAGE_MIME_TYPES)[number],
    )
    ? detected
    : null;
}

export const ALLOWED_VIDEO_TYPES = [
  "video/mp4",
  "video/webm",
  "video/quicktime",
] as const;

const ALLOWED_MIME_TYPES = new Set<string>([
  ...ALLOWED_IMAGE_TYPES,
  ...ALLOWED_VIDEO_TYPES,
]);

export function hasSvgRoot(buffer: Buffer): boolean {
  const prefix = buffer.toString("utf8", 0, 4096);
  return /^\s*(?:<\?xml\s[^?]*\?>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<svg(?=[\s>/])/.test(
    prefix,
  );
}

export async function detectImageMimeType(
  buffer: Buffer,
  rasterMimeTypes: readonly string[] = ALLOWED_IMAGE_TYPES,
): Promise<string | null> {
  try {
    const detected = await fileTypeFromBuffer(buffer);
    if (
      detected &&
      rasterMimeTypes.some(
        (mime) => mime !== "image/svg+xml" && mime === detected.mime,
      )
    )
      return detected.mime;
  } catch {
    // The local signatures below cover the image formats accepted here.
  }

  if (
    buffer.length >= 8 &&
    buffer
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return "image/png";
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  )
    return "image/jpeg";
  if (/^GIF8[79]a/.test(buffer.toString("ascii", 0, 6))) return "image/gif";
  if (
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  if (
    buffer.toString("ascii", 4, 8) === "ftyp" &&
    /^(?:avif|avis)$/.test(buffer.toString("ascii", 8, 12))
  )
    return "image/avif";
  return hasSvgRoot(buffer) ? "image/svg+xml" : null;
}

export class FileValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileValidationError";
  }
}

export async function validateFileType(
  buffer: Buffer,
  declaredMimeType: string,
): Promise<void> {
  // 检查声明的 MIME type 是否在允许列表中
  if (!ALLOWED_MIME_TYPES.has(declaredMimeType)) {
    throw new FileValidationError(
      `MIME type ${declaredMimeType} is not allowed`,
    );
  }

  // SVG 特殊处理
  if (declaredMimeType === "image/svg+xml") {
    if (!hasSvgRoot(buffer)) {
      throw new FileValidationError("File is not a valid SVG");
    }
    return;
  }

  const detected = await fileTypeFromBuffer(buffer);
  if (!detected) throw new FileValidationError("Could not detect file type");
  if (detected.mime !== declaredMimeType)
    throw new FileValidationError(
      `File type mismatch: declared ${declaredMimeType}, detected ${detected.mime}`,
    );
}

/**
 * 验证文件大小
 */
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

export function validateFileSize(size: number, limit = MAX_FILE_SIZE): void {
  if (size > limit) {
    throw new FileValidationError(
      `File size ${size} exceeds maximum of ${limit} bytes`,
    );
  }
}
