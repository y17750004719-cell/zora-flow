import { z } from "zod";

export const SYSTEM_FONT_FORMATS = ["ttf", "otf", "ttc"] as const;
export const systemFontFormatSchema = z.enum(SYSTEM_FONT_FORMATS);

export function isValidSfntOrTtcHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    ((bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0) ||
      String.fromCharCode(...bytes.subarray(0, 4)) === "OTTO" ||
      String.fromCharCode(...bytes.subarray(0, 4)) === "true" ||
      String.fromCharCode(...bytes.subarray(0, 4)) === "ttcf")
  );
}

export const systemFontsQuerySchema = z.object({
  q: z.string().max(100).optional(),
  cjkOnly: z
    .preprocess(
      (value) => (value === "true" ? true : value === "false" ? false : value),
      z.boolean(),
    )
    .optional(),
  format: systemFontFormatSchema.optional(),
  refresh: z
    .preprocess(
      (value) => (value === "true" ? true : value === "false" ? false : value),
      z.boolean(),
    )
    .optional(),
  limit: z.coerce.number().int().min(1).max(2000).default(500),
  offset: z.coerce.number().int().min(0).default(0),
});

export const systemFontFaceSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{20}$/),
  family: z.string().min(1),
  localizedNames: z.array(z.string()),
  style: z.string(),
  postscriptName: z.string().nullable(),
  format: systemFontFormatSchema,
  weight: z.number().int().min(1).max(1000),
  italic: z.boolean(),
  size: z.number().int().nonnegative(),
});

export const systemFontFamilySchema = z.object({
  family: z.string().min(1),
  localizedNames: z.array(z.string()),
  styles: z.array(z.string()),
  cjk: z.boolean(),
  source: z.literal("local"),
  faces: z.array(systemFontFaceSchema),
});

export type SystemFontFamily = z.infer<typeof systemFontFamilySchema>;
export type SystemFontFace = z.infer<typeof systemFontFaceSchema>;

export const systemFontsListResponseSchema = z.object({
  total: z.number().int().nonnegative(),
  returned: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  families: z.array(systemFontFamilySchema),
});
