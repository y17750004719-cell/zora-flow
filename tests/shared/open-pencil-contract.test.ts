import {
  OPEN_PENCIL_APP_ID,
  OPEN_PENCIL_NODE_TYPE,
  isValidWorkflowConnection,
  openPencilStatusResponseSchema,
  workflowCanvasNodeSchema,
} from "@zora/shared";
import { expect, it } from "vitest";

const node = {
  id: "design",
  type: OPEN_PENCIL_NODE_TYPE,
  position: { x: 1, y: 2 },
  data: {
    label: "OpenPencil",
    appId: OPEN_PENCIL_APP_ID,
    editorMode: "launcher",
    designDocumentId: "document",
    previewAssetId: "preview",
    sourceRevision: 2,
  },
};

it("round-trips a launcher with the reserved document fields", () => {
  expect(
    workflowCanvasNodeSchema.parse(JSON.parse(JSON.stringify(node))),
  ).toEqual(node);
  expect(
    workflowCanvasNodeSchema.safeParse({
      ...node,
      data: { ...node.data, editorMode: "embedded" },
    }).success,
  ).toBe(false);
});

it("refuses connections to and from OpenPencil", () => {
  const image = { id: "image", type: "image-generator" };
  for (const [source, target] of [
    [node, image],
    [image, node],
  ] as const) {
    expect(
      isValidWorkflowConnection([node, image], [], {
        source: source.id,
        target: target.id,
      }),
    ).toBe(false);
  }
});

it("accepts available and unavailable status payloads", () => {
  expect(
    openPencilStatusResponseSchema.safeParse({
      available: true,
      version: "v0.19.0",
      upstreamCommit: "abc",
      origin: "http://127.0.0.1:3002",
      url: "http://127.0.0.1:3002/",
    }).success,
  ).toBe(true);
  expect(
    openPencilStatusResponseSchema.safeParse({
      available: false,
      version: null,
      upstreamCommit: null,
      origin: null,
      url: null,
      reason: "missing_bundle",
    }).success,
  ).toBe(true);
});
