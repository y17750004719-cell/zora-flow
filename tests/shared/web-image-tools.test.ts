import {
  IMAGE_SEARCH_DEFAULT_BASE_URLS,
  imageSearchConnectionConfigSchema,
  imageSearchEngineSchema,
  imageSearchOutputSchema,
  persistWebImageRequestSchema,
} from "@zora/shared";
import { describe, expect, it } from "vitest";

describe("web image contracts", () => {
  it("allows only the supported providers in fallback order", () => {
    expect(imageSearchEngineSchema.options).toEqual(["serper", "tavily"]);
    expect(IMAGE_SEARCH_DEFAULT_BASE_URLS).toEqual({
      serper: "https://google.serper.dev",
      tavily: "https://api.tavily.com",
    });
  });

  it("defaults search policy and rejects unknown fields", () => {
    expect(
      imageSearchConnectionConfigSchema.parse({ engine: "serper" }),
    ).toEqual({ engine: "serper", priority: 100, safeSearch: "moderate" });
    expect(
      imageSearchConnectionConfigSchema.safeParse({
        engine: "serper",
        nope: true,
      }).success,
    ).toBe(false);
  });
  it("validates output and persist requests", () => {
    expect(
      imageSearchOutputSchema.safeParse({
        query: "chair",
        summary: "1 result",
        images: [],
      }).success,
    ).toBe(true);
    expect(
      persistWebImageRequestSchema.safeParse({ proxyToken: "x", extra: true })
        .success,
    ).toBe(false);
  });
});
