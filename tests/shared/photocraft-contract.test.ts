import {
  PHOTOCRAFT_CAPABILITIES,
  photocraftDocumentSchema,
  photocraftSaveDocumentRequestSchema,
  workflowCanvasNodeSchema,
} from "@zora/shared";
import { expect, it } from "vitest";

it("preserves PhotoCraft nodes and accepts the initial revision only on commits", () => {
  const id = "a1f35ba0-f84d-4ede-9f4a-908092d891a7";
  expect(
    workflowCanvasNodeSchema.parse({
      id,
      type: "photocraft",
      position: { x: 0, y: 0 },
      data: {
        appId: "photocraft",
        label: "修图",
        designDocumentId: id,
        previewAssetId: id,
        previewRevision: 2,
        sourceRevision: 2,
      },
    }).data,
  ).toMatchObject({ appId: "photocraft", previewRevision: 2 });
  expect(
    photocraftSaveDocumentRequestSchema.parse({
      projectId: id,
      title: "  中文  ",
      baseRevision: 0,
      commitId: id,
    }).title,
  ).toBe("中文");
  expect(
    photocraftDocumentSchema.safeParse({ appId: "open-pencil" }).success,
  ).toBe(false);
  expect(PHOTOCRAFT_CAPABILITIES.generativeFill).toBe(false);
});
