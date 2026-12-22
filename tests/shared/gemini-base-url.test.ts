import { normalizeGeminiBaseUrl } from "@zora/shared";
import { expect, it } from "vitest";

it.each([
  ["/v1", ""],
  ["/v1/", ""],
  ["/v1beta", ""],
  ["/V1BETA///", ""],
  ["/proxy/v1", "/proxy"],
  ["/proxy/v1beta/", "/proxy"],
  ["/v1/proxy", "/v1/proxy"],
  ["/v1beta2", "/v1beta2"],
  ["/my-v1", "/my-v1"],
])("normalizes Gemini endpoint %s", (input, output) => {
  expect(normalizeGeminiBaseUrl(`https://relay.test${input}`)).toBe(
    `https://relay.test${output}`,
  );
});
