import {
  type ImageOutputOptions,
  supportsImageOutputCompression,
  supportsTransparentImageFormat,
} from "@zora/shared";
import type { z } from "zod";
export function validateImageProviderOptions(
  options: ImageOutputOptions,
  context: z.RefinementCtx,
) {
  const issue = (field: string, message: string) =>
    context.addIssue({ code: "custom", path: [field], message });
  if (
    options.outputCompression !== undefined &&
    !supportsImageOutputCompression(options.outputFormat)
  )
    issue("outputCompression", "Output compression requires JPEG or WebP.");
  if (
    options.background === "transparent" &&
    !supportsTransparentImageFormat(options.outputFormat)
  )
    issue(
      "background",
      "Transparent backgrounds require PNG or WebP output when a format is specified.",
    );
  if (
    options.outputFormat !== "gif" &&
    (options.frameCount !== undefined || options.frameDurationMs !== undefined)
  )
    issue("frameCount", "GIF frame options require outputFormat=gif.");
  if (options.svg !== undefined && options.outputFormat !== "svg")
    issue("svg", "SVG options require outputFormat=svg.");
}
