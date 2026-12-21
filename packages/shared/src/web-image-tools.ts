import { z } from "zod";
import { assetObjectSchema } from "./contracts.js";

export const IMAGE_SEARCH_ENGINES = [
  "serper",
  "tavily",
  "brave",
  "serpapi",
] as const;
export const imageSearchEngineSchema = z.enum(IMAGE_SEARCH_ENGINES);
export type ImageSearchEngine = z.infer<typeof imageSearchEngineSchema>;
export const IMAGE_SEARCH_DEFAULT_BASE_URLS: Record<ImageSearchEngine, string> =
  {
    serper: "https://google.serper.dev",
    tavily: "https://api.tavily.com",
    brave: "https://api.search.brave.com",
    serpapi: "https://serpapi.com",
  };
export const imageSearchConnectionConfigSchema = z
  .object({
    engine: imageSearchEngineSchema,
    priority: z.number().int().min(1).max(999).default(100),
    safeSearch: z.enum(["off", "moderate", "strict"]).default("moderate"),
  })
  .strict();
export type ImageSearchConnectionConfig = z.infer<
  typeof imageSearchConnectionConfigSchema
>;
export const webReferenceImageSchema = z.object({
  id: z.string().min(1).max(64),
  webRef: z
    .string()
    .regex(/^web:[a-zA-Z0-9_-]{4,64}$/)
    .optional(),
  title: z.string().max(200),
  thumbnailUrl: z.string().url().optional(),
  imageUrl: z.string().url(),
  sourceUrl: z.string().url().optional(),
  sourceName: z.string().max(120).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  proxyToken: z.string().min(1).max(256),
});
export type WebReferenceImage = z.infer<typeof webReferenceImageSchema>;
export const imageSearchOutputSchema = z.object({
  query: z.string(),
  site: z.string().optional(),
  provider: imageSearchEngineSchema.optional(),
  connectionId: z.string().optional(),
  cached: z.boolean().optional(),
  degraded: z.boolean().optional(),
  degradedReason: z.string().optional(),
  summary: z.string(),
  error: z.string().optional(),
  images: z.array(webReferenceImageSchema),
});
export type ImageSearchOutput = z.infer<typeof imageSearchOutputSchema>;
export const linkPreviewOutputSchema = z.object({
  url: z.string().url(),
  finalUrl: z.string().url().optional(),
  kind: z.enum(["webpage", "image"]),
  title: z.string().max(300),
  description: z.string().max(500).optional(),
  siteName: z.string().max(120).optional(),
  degraded: z.boolean().optional(),
  degradedReason: z.string().optional(),
  summary: z.string(),
  error: z.string().optional(),
  images: z.array(webReferenceImageSchema),
});
export type LinkPreviewOutput = z.infer<typeof linkPreviewOutputSchema>;
export const persistWebImageRequestSchema = z
  .object({
    proxyToken: z.string().min(1).max(256),
    projectId: z.string().min(1).optional(),
    canvasId: z.string().min(1).optional(),
    title: z.string().trim().max(200).optional(),
  })
  .strict();
export const persistWebImageResponseSchema = z.object({
  asset: assetObjectSchema,
  url: z.string().min(1),
  mimeType: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type PersistWebImageResponse = z.infer<
  typeof persistWebImageResponseSchema
>;
export const refreshWebImageTokensRequestSchema = z
  .object({
    sessionId: z.string().min(1),
    messageId: z.string().min(1),
    toolCallId: z.string().min(1),
  })
  .strict();
export const refreshWebImageTokensResponseSchema = z.object({
  tokens: z.record(z.string(), z.string().min(1)),
});
