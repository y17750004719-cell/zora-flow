import { z } from "zod";
import { imagePreferenceParamsSchema } from "./media-preferences.js";

const modelName = z
  .string()
  .max(160)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._/()+-]*$/u);
const zhenzhen = z.object({
  mode: z.enum(["std", "standard", "pro", "fast", "normal"]).optional(),
  fps: z.number().finite().optional(),
  generate_audio: z.boolean().optional(),
  return_last_frame: z.boolean().optional(),
  draft: z.boolean().optional(),
  seed: z.number().int().optional(),
  watermark: z.boolean().optional(),
  prompt_extend: z.boolean().optional(),
  prompt_optimizer: z.boolean().optional(),
  safety_tolerance: z.number().finite().optional(),
  output_format: z.enum(["mp4", "mov"]).optional(),
  frames: z.number().int().optional(),
});

export function readMediaVideoPluginParams(raw: Record<string, unknown>) {
  const fields = Object.entries(zhenzhen.shape).flatMap(([key, schema]) => {
    const parsed = schema.safeParse(raw[key]);
    return parsed.success && parsed.data !== undefined
      ? [[key, parsed.data]]
      : [];
  });
  return fields.length
    ? { zhenzhen: zhenzhen.parse(Object.fromEntries(fields)) }
    : undefined;
}

export const mediaGenerationParamsSchema = imagePreferenceParamsSchema.extend({
  aspectRatio: z
    .string()
    .regex(/^(?:\d{1,5}:\d{1,5}|auto|adaptive)$/)
    .optional(),
  resolution: z
    .string()
    .regex(/^(?:auto|(?:\d+\.)?\d{1,4}[kp])$/i)
    .optional(),
  quality: z.enum(["auto", "low", "medium", "high", "xhigh", "max"]).optional(),
  svg: z
    .object({
      model: modelName.optional(),
      reasoning: imagePreferenceParamsSchema.shape.svg.unwrap().shape.reasoning,
    })
    .optional(),
  size: z
    .string()
    .regex(/^\d{1,5}x\d{1,5}$/)
    .optional(),
  inputFidelity: z.enum(["low", "high"]).optional(),
  n: z.number().int().min(1).max(10).optional(),
  duration: z.number().int().min(1).max(600).optional(),
  enableAudio: z.boolean().optional(),
  pluginOptions: z.object({ zhenzhen }).optional(),
});

export type MediaGenerationParams = z.infer<typeof mediaGenerationParamsSchema>;

// Keep safe fields even when one field in a legacy or invalid request cannot be displayed.
export function readMediaGenerationParams(
  raw: Record<string, unknown>,
): MediaGenerationParams {
  return Object.fromEntries(
    Object.entries(mediaGenerationParamsSchema.shape).flatMap(
      ([key, schema]) => {
        const result = schema.safeParse(raw[key]);
        return result.success && result.data !== undefined
          ? [[key, result.data]]
          : [];
      },
    ),
  );
}

export const mediaGenerationDetailsSchema = z.object({
  version: z.literal(1),
  medium: z.enum(["image", "video"]),
  preferenceMode: z.enum(["manual", "auto"]),
  modelSource: z.enum([
    "manual_preference",
    "agent_auto",
    "mention_auto",
    "auto_default_fallback",
  ]),
  model: modelName.optional(),
  modelDisplayName: modelName.optional(),
  submission: z.enum(["not_submitted", "queued", "submitted", "unconfirmed"]),
  selected: mediaGenerationParamsSchema.optional(),
  effective: mediaGenerationParamsSchema,
  automaticDuration: z.literal(true).optional(),
  task: z.object({
    inputImageCount: z.number().int().nonnegative(),
    hasInputVideo: z.boolean(),
  }),
});
export type MediaGenerationDetails = z.infer<
  typeof mediaGenerationDetailsSchema
>;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function readImageGenerationToolInput(value: unknown) {
  const record = asRecord(value);
  if (!record) return undefined;
  // Historical traces store the arguments under input, sometimes as JSON text.
  let input = Object.hasOwn(record, "input") ? record.input : record;
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      return undefined;
    }
  }
  const args = asRecord(input);
  return args?.type === "tool_call" ? asRecord(args.args) : args;
}

export function publicMediaModel(value: unknown) {
  if (typeof value !== "string" || /(?:https?:\/\/|data:|^sk-)/i.test(value))
    return undefined;
  const parsed = modelName.safeParse(value.split(":").at(-1));
  return parsed.success ? parsed.data : undefined;
}

export function redactMediaDetailText(value: string) {
  return value
    .replace(/(?:[\w-]+\/)?conn[-_][\w-]+:?/gi, "[已隐藏]")
    .replace(
      /(?:https?:\/\/|data:|(?:asset|imageRef|message|canvas|generated):)\S+/gi,
      "[已隐藏]",
    )
    .replace(
      /\b(?:Bearer\s+[^\s,;]+|sk-[\w-]{6,}|AIza[\w-]{20,})/gi,
      "[已隐藏]",
    )
    .replace(
      /["']?\b(?:api[_-]?key|(?:access[_-]?)?token|authorization|secret|password|baseUrl|connectionId|jobId|assetId|canvasNodeId|imageRef)["']?\s*[=:]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "[已隐藏]",
    );
}

export const visualCheckSummarySchema = z.object({
  status: z.enum(["completed", "skipped"]),
  verdict: z.enum(["pass", "minor_issues", "major_issues"]).optional(),
  skipReason: z.string().max(64).optional(),
  passedChecks: z.array(z.string().max(240)).max(4).default([]),
  objectiveIssues: z.array(z.string().max(240)).max(4).default([]),
  suggestedTweaks: z.array(z.string().max(240)).max(3).default([]),
  inspectedRefCount: z.number().int().min(0).max(3).optional(),
  checkedAssetId: z.string().max(128).optional(),
});
export type VisualCheckSummary = z.infer<typeof visualCheckSummarySchema>;
export const followUpSuggestionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().trim().min(2).max(48),
  prompt: z.string().trim().min(4).max(400),
  targetAssetId: z.string().min(1).max(128).optional(),
});
export type FollowUpSuggestion = z.infer<typeof followUpSuggestionSchema>;
