import {
  designAppIdSchema,
  designAppToggleRequestSchema,
  openPencilStatusResponseSchema,
} from "@zora/shared";
import { expect, it } from "vitest";

it("accepts both design app IDs and requires a boolean toggle", () => {
  expect(designAppIdSchema.options).toEqual(["open-pencil", "photocraft"]);
  expect(designAppToggleRequestSchema.parse({ enabled: false })).toEqual({
    enabled: false,
  });
  expect(
    designAppToggleRequestSchema.safeParse({ enabled: "false" }).success,
  ).toBe(false);
});

it("accepts disabled and all existing editor status payloads", () => {
  const unavailable = {
    available: false,
    version: null,
    upstreamCommit: null,
    url: null,
    origin: null,
  };
  expect(
    openPencilStatusResponseSchema.parse({
      ...unavailable,
      reason: "missing_bundle",
    }),
  ).toEqual({ ...unavailable, reason: "missing_bundle" });
  expect(
    openPencilStatusResponseSchema.parse({
      ...unavailable,
      enabled: false,
      reason: "disabled",
    }),
  ).toEqual({ ...unavailable, enabled: false, reason: "disabled" });
});
