import { randomUUID } from "node:crypto";
import {
  type WorkflowCanvasContent,
  workflowCanvasContentSchema,
} from "@zora/shared";
import { expect, it } from "vitest";
import { createGeneratedWorkflowNode } from "../../../../apps/server/src/features/canvas/generated-workflow-node";

const empty = () =>
  workflowCanvasContentSchema.parse({
    format: "zora-workflow",
    version: 1,
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  });
const result = (width: number, height: number, mime_type: string) => ({
  asset_id: randomUUID(),
  signed_url: "",
  object_path: "",
  width,
  height,
  mime_type,
});

function addBatch(content: WorkflowCanvasContent, runId?: string) {
  return Array.from({ length: 6 }, (_, i) => {
    const video = i === 3;
    const node = createGeneratedWorkflowNode(
      content,
      String(i),
      result(
        video ? 1600 : 500,
        i % 2 ? 900 : 450,
        video ? "video/mp4" : "image/png",
      ),
      runId ? { placement: { run_id: runId } } : {},
    );
    content.nodes.push(node);
    return node;
  });
}

it.each(["batch", undefined])(
  "lays out mixed media in at most four columns (%s)",
  (runId) => {
    const content = empty();
    const nodes = addBatch(content, runId);
    const [first, , , , fifth] = nodes;
    if (!first || !fifth) throw new Error("Expected a six-node batch");
    expect(nodes.slice(0, 4).map(({ position }) => position.y)).toEqual(
      Array(4).fill(first.position.y),
    );
    expect(fifth.position.x).toBe(first.position.x);
    expect(fifth.position.y).toBeGreaterThanOrEqual(
      first.position.y + 400 + 32,
    );
    for (const [index, a] of nodes.entries())
      for (const b of nodes.slice(index + 1)) {
        expect(
          a.position.x + (a.width ?? 0) + 32 <= b.position.x ||
            a.position.y + (a.height ?? 0) + 32 <= b.position.y,
        ).toBe(true);
      }
  },
);

it("positions around an oversized legacy video using its default aspect and stays outside its label", () => {
  const content = empty();
  content.nodes.push({
    type: "video-generator",
    id: "legacy",
    width: 20_000,
    position: { x: -5000, y: -3500 },
    data: { label: "旧视频", status: "idle" },
  });
  const node = createGeneratedWorkflowNode(
    content,
    "next",
    result(400, 400, "image/png"),
    {},
  );
  expect(
    node.position.x + 400 + 32 <= -5000 ||
      node.position.x >= 15000 + 32 ||
      node.position.y + 400 + 32 <= -3500 ||
      node.position.y >= -3500 + 11250 + 32,
  ).toBe(true);
});

it("accepts only a single acyclic video-frame lineage edge", () => {
  const content = empty();
  const [image, , , video] = addBatch(content, "lineage");
  if (!image || !video) throw new Error("Expected an image and video");
  const edge = {
    id: "lineage",
    source: video.id,
    target: image.id,
    sourceHandle: "frame",
    targetHandle: "lineage",
  };
  expect(
    workflowCanvasContentSchema.safeParse({ ...content, edges: [edge] })
      .success,
  ).toBe(true);
  expect(
    workflowCanvasContentSchema.safeParse({
      ...content,
      edges: [edge, { ...edge, id: "duplicate" }],
    }).success,
  ).toBe(false);
  expect(
    workflowCanvasContentSchema.safeParse({
      ...content,
      edges: [{ ...edge, sourceHandle: "image" }],
    }).success,
  ).toBe(false);
  expect(
    workflowCanvasContentSchema.safeParse({
      ...content,
      edges: [
        edge,
        {
          id: "cycle",
          source: image.id,
          target: video.id,
          sourceHandle: "image",
          targetHandle: "image",
        },
      ],
    }).success,
  ).toBe(false);
});
