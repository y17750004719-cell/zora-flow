import { describe, expect, it } from "vitest";
import {
  FileValidationError,
  detectImageMimeType,
  detectRasterImageMimeType,
  validateFileSize,
  validateFileType,
} from "../../../apps/server/src/lib/file-validation.js";

describe("image MIME detection", () => {
  it.each([
    ["image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0x00])],
    [
      "image/png",
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ],
    ["image/webp", Buffer.from("RIFF0000WEBP", "ascii")],
    ["image/gif", Buffer.from("GIF89a", "ascii")],
    ["image/svg+xml", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
  ])("detects %s", async (mimeType, bytes) => {
    await expect(detectImageMimeType(bytes)).resolves.toBe(mimeType);
  });

  it("accepts a root SVG after the BOM, declaration and comments", async () => {
    const bytes = Buffer.from(
      '\uFEFF \n<?xml version="1.0"?>\n<!-- first -->\n<!-- second -->\n<svg/>',
    );
    await expect(detectImageMimeType(bytes)).resolves.toBe("image/svg+xml");
    await expect(
      validateFileType(bytes, "image/svg+xml"),
    ).resolves.toBeUndefined();
  });

  it.each([
    "<!DOCTYPE html><html><body><svg></svg></body></html>",
    "<!-- first --><html></html><!-- second --><svg/>",
    "<svgDocument/>",
  ])("rejects content without an SVG root: %s", async (content) => {
    const bytes = Buffer.from(content);
    await expect(detectImageMimeType(bytes)).resolves.toBeNull();
    await expect(validateFileType(bytes, "image/svg+xml")).rejects.toThrow(
      "File is not a valid SVG",
    );
  });

  it("keeps strict declared-type validation", async () => {
    await expect(
      validateFileType(Buffer.from([0xff, 0xd8, 0xff, 0x00]), "image/png"),
    ).rejects.toBeInstanceOf(FileValidationError);
  });
});

describe("validateFileSize", () => {
  it("should accept files within size limit", () => {
    expect(() => validateFileSize(1024)).not.toThrow();
    expect(() => validateFileSize(5 * 1024 * 1024)).not.toThrow(); // 5MB
  });

  it("should reject files exceeding 10MB", () => {
    const size = 11 * 1024 * 1024; // 11MB
    expect(() => validateFileSize(size)).toThrow(FileValidationError);
    expect(() => validateFileSize(size)).toThrow("exceeds maximum");
  });

  it("should accept file at exact limit", () => {
    const size = 10 * 1024 * 1024; // 10MB
    expect(() => validateFileSize(size)).not.toThrow();
  });
});

describe("validateFileType", () => {
  it("should accept valid PNG file", async () => {
    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    const pngBuffer = Buffer.from([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...Array(100).fill(0),
    ]);
    await expect(
      validateFileType(pngBuffer, "image/png"),
    ).resolves.not.toThrow();
  });

  it("should accept valid JPEG file", async () => {
    // JPEG magic bytes: FF D8 FF
    const jpegBuffer = Buffer.from([
      0xff,
      0xd8,
      0xff,
      0xe0,
      0x00,
      0x10,
      0x4a,
      0x46,
      ...Array(100).fill(0),
    ]);
    await expect(
      validateFileType(jpegBuffer, "image/jpeg"),
    ).resolves.not.toThrow();
  });

  it("should accept valid SVG file", async () => {
    const svgBuffer = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>',
    );
    await expect(
      validateFileType(svgBuffer, "image/svg+xml"),
    ).resolves.not.toThrow();
  });

  it("should reject SVG without svg tag", async () => {
    const invalidSvgBuffer = Buffer.from("<html><body>Not SVG</body></html>");
    await expect(
      validateFileType(invalidSvgBuffer, "image/svg+xml"),
    ).rejects.toThrow(FileValidationError);
  });

  it("should reject type mismatch", async () => {
    // PNG buffer but declared as JPEG
    const pngBuffer = Buffer.from([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...Array(100).fill(0),
    ]);
    await expect(validateFileType(pngBuffer, "image/jpeg")).rejects.toThrow(
      FileValidationError,
    );
    await expect(validateFileType(pngBuffer, "image/jpeg")).rejects.toThrow(
      "File type mismatch",
    );
  });

  it("should reject disallowed MIME types", async () => {
    const buffer = Buffer.from("test data");
    await expect(
      validateFileType(buffer, "application/x-executable"),
    ).rejects.toThrow(FileValidationError);
    await expect(
      validateFileType(buffer, "application/x-executable"),
    ).rejects.toThrow("is not allowed");
  });

  it("should reject files with no detectable type", async () => {
    const randomBuffer = Buffer.from([0x00, 0x01, 0x02, 0x03]);
    await expect(validateFileType(randomBuffer, "image/png")).rejects.toThrow(
      FileValidationError,
    );
    await expect(validateFileType(randomBuffer, "image/png")).rejects.toThrow(
      "Could not detect file type",
    );
  });
});

it.each([
  ["image/jpeg", Buffer.from([255, 216, 255, 0])],
  ["image/png", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])],
  ["image/webp", Buffer.from("RIFF0000WEBP")],
  ["image/gif", Buffer.from("GIF89a")],
  ["image/avif", Buffer.from("0000ftypavif")],
  [null, Buffer.from("<svg onload='x'/>")],
  [null, Buffer.from("<!doctype html><title>HTML</title>")],
])("detects only raster signatures: %s", async (type, bytes) => {
  await expect(detectRasterImageMimeType(bytes)).resolves.toBe(type);
});
