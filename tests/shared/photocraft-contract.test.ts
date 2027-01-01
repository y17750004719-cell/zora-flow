import {
  type ImageModelCapabilities,
  PHOTOCRAFT_CAPABILITIES,
  PHOTOCRAFT_FILL_MAX_REFERENCES,
  isPhotoCraftFillModelSupported,
  photoCraftFillSnapshotMetaSchema,
  photoCraftMaxReferenceImages,
  photoCraftStatus,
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
  expect(PHOTOCRAFT_CAPABILITIES.generativeFill).toBe(true);
});

it("retains selection geometry and undo history in host status", () => {
  const selection = {
    bounds: [2, 3, 12, 14],
    screen: { x: 40, y: 50, width: 100, height: 110 },
    viewport: { x: 30, y: 40, width: 400, height: 500 },
    editing: false,
  };
  expect(
    photoCraftStatus.parse({
      hasDocument: true,
      documentId: "DocId(1)",
      revision: 2,
      dirty: true,
      name: "fixture.png",
      width: 120,
      height: 140,
      selection,
      canUndo: true,
      canRedo: false,
    }),
  ).toMatchObject({ selection, canUndo: true, canRedo: false });
  expect(
    photoCraftFillSnapshotMetaSchema.safeParse({
      hasDocument: true,
      documentId: "DocId(1)",
      revision: 2,
      fillToken: 1,
      crop: { x: 0, y: 0, width: 8192, height: 4097 },
    }).success,
  ).toBe(false);
});

it("reserves input slots for the original and any selection guide", () => {
  const reference: ImageModelCapabilities = {
    inputModes: ["image-to-image"],
    maxInputImages: 16,
    maxOutputs: 1,
    resolutions: [],
    qualities: [],
    outputFormats: ["png"],
  };
  expect(isPhotoCraftFillModelSupported(reference)).toBe(true);
  expect(photoCraftMaxReferenceImages(reference)).toBe(14);
  expect(
    photoCraftMaxReferenceImages({ ...reference, supportsEditMask: true }),
  ).toBe(PHOTOCRAFT_FILL_MAX_REFERENCES);
  expect(PHOTOCRAFT_FILL_MAX_REFERENCES).toBe(14);
  const unsupported = { ...reference, maxInputImages: 1 };
  expect(isPhotoCraftFillModelSupported(unsupported)).toBe(false);
  expect(photoCraftMaxReferenceImages(unsupported)).toBe(0);
});
