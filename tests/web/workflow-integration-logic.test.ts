import type { WorkflowNode } from "@/components/workflow/types";
import {
  getWorkflowImageItems,
  selectedWorkflowImageIds,
} from "@/components/workflow/utils/canvas-images";
import {
  duplicateSelection,
  historyKey,
  replayHistory,
} from "@/components/workflow/utils/history";
import { resolveNodeReferenceImage } from "@/components/workflow/utils/reference-order";
import {
  mergeWorkflowRemote,
  reconcileWorkflowNodes,
  workflowContentKey,
} from "@/components/workflow/utils/sync";
import { discoveredNodes } from "@/providers/generated-addons";
import type { WorkflowCanvasContent } from "@zora/shared";
import { describe, expect, it } from "vitest";

const hasRunningHub = discoveredNodes.some(
  (node) => node.manifest.id === "runninghub",
);

const node = (id: string): WorkflowNode => ({
  id,
  type: "image-generator",
  position: { x: 0, y: 0 },
  data: { label: id, prompt: "original", outputs: [] },
});
const output = (jobId: string) => ({
  id: `output-${jobId}`,
  assetId: `asset-${jobId}`,
  width: 512,
  height: 512,
  mimeType: "image/png",
  createdAt: "2026-11-11T00:00:00Z",
  jobId,
});
const content = (nodes: WorkflowNode[]): WorkflowCanvasContent => ({
  format: "zora-workflow",
  version: 1,
  nodes: nodes as WorkflowCanvasContent["nodes"],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
});
const agent = (): WorkflowNode => ({
  ...node("agent-job"),
  type: "image-input",
  data: {
    label: "result",
    assetId: "asset-job",
    origin: "agent",
    outputs: [{ ...output("job"), mimeType: "image/webp" }],
  },
});

describe("workflow editing while generation completes", () => {
  it("uses the same 256px thumbnail for SVG inputs and generated references", () => {
    const assetId = "vector/image";
    const mimeType = "image/svg+xml";
    const generated = { ...output("svg"), assetId, mimeType };
    const input: WorkflowNode = {
      ...node("input"),
      type: "image-input",
      data: { label: "SVG", assetId, fileName: "vector.svg" },
    };
    const generator = {
      ...node("generator"),
      data: {
        label: "SVG",
        outputs: [generated],
        currentOutputId: generated.id,
      },
    };
    for (const source of [input, generator]) {
      const [item] = getWorkflowImageItems([source]);
      expect(item?.thumbnailUrl).toMatch(
        /\/api\/uploads\/vector%2Fimage\/preview\?size=256$/,
      );
      expect(resolveNodeReferenceImage(source)).toMatchObject({
        assetId,
        mimeType,
        imageUrl: item?.thumbnailUrl,
      });
    }
  });

  it("uses persisted image MIME, then extension, before its legacy fallback", () => {
    const image = (data: Partial<WorkflowNode["data"]>): WorkflowNode => ({
      id: "input",
      type: "image-input",
      position: { x: 0, y: 0 },
      data: {
        ...data,
        label: "image",
        assetId: "asset",
      } as WorkflowNode["data"],
    });
    expect(
      getWorkflowImageItems([image({ mimeType: "image/jpeg" })])[0],
    ).toMatchObject({ mimeType: "image/jpeg" });
    expect(
      getWorkflowImageItems([image({ fileName: "old.webp" })])[0],
    ).toMatchObject({ mimeType: "image/webp" });
    expect(
      getWorkflowImageItems([image({ fileName: "shape.svg" })])[0],
    ).toMatchObject({
      mimeType: "image/svg+xml",
    });
    expect(
      getWorkflowImageItems([image({ fileName: "jpg" })])[0],
    ).toMatchObject({
      mimeType: "image/png",
    });
    expect(getWorkflowImageItems([image({})])[0]).toMatchObject({
      mimeType: "image/png",
    });
  });

  it.skipIf(!hasRunningHub)(
    "ignores add-on runtime fields in undo history and resets pending fields on duplicates",
    () => {
      const runningHub = {
        ...node("workflow"),
        type: "runninghub-workflow",
        selected: true,
        data: {
          label: "workflow",
          runKey: "pending",
          resultNotice: "unsupported",
          workflowFields: [],
        },
      };
      expect(historyKey({ nodes: [runningHub], edges: [] })).toBe(
        historyKey({
          nodes: [
            {
              ...runningHub,
              data: {
                ...runningHub.data,
                runKey: "later",
                resultNotice: undefined,
              },
            },
          ],
          edges: [],
        }),
      );
      const duplicate = duplicateSelection({ nodes: [runningHub], edges: [] });
      expect(duplicate.nodes[1]?.data.runKey).toBeUndefined();
    },
  );

  it("undoes a move without rolling back output, progress or remotely appended nodes", () => {
    const before = node("editable");
    const after = { ...before, position: { x: 200, y: 100 } };
    const completed = {
      ...after,
      data: {
        ...after.data,
        status: "succeeded" as const,
        outputs: [output("done")],
      },
    };
    const result = replayHistory(
      { nodes: [completed, agent()], edges: [] },
      {
        before: { nodes: [before], edges: [] },
        after: { nodes: [after], edges: [] },
      },
      true,
      new Map(),
    );
    expect(result.nodes[0]).toMatchObject({
      position: before.position,
      data: { status: "succeeded", outputs: [output("done")] },
    });
    expect(result.nodes[1]?.id).toBe("agent-job");
  });
  it("undoes node creation without deleting an unrelated Agent result", () => {
    const created = node("local");
    const result = replayHistory(
      { nodes: [created, agent()], edges: [] },
      {
        before: { nodes: [], edges: [] },
        after: { nodes: [created], edges: [] },
      },
      true,
      new Map(),
    );
    expect(result.nodes.map((item) => item.id)).toEqual(["agent-job"]);
  });
  it("restores a deleted node with its latest task receipt", () => {
    const previous = node("local");
    const latest = {
      ...previous,
      data: {
        ...previous.data,
        jobId: "running-job",
        status: "running" as const,
      },
    };
    const result = replayHistory(
      { nodes: [], edges: [] },
      {
        before: { nodes: [previous], edges: [] },
        after: { nodes: [], edges: [] },
      },
      true,
      new Map([[latest.id, latest]]),
    );
    expect(result.nodes[0]?.data.jobId).toBe("running-job");
  });
  it("copies selected internal edges and media references without subscribing to the original job", () => {
    const first = {
      ...node("first"),
      selected: true,
      data: {
        label: "first",
        status: "running" as const,
        jobId: "in-flight",
        outputs: [output("old")],
        origin: "agent" as const,
      },
    };
    const second = { ...node("second"), selected: true };
    const duplicated = duplicateSelection({
      nodes: [first, second],
      edges: [{ id: "edge", source: "first", target: "second" }],
    });
    expect(duplicated.nodes).toHaveLength(4);
    const clone = duplicated.nodes[2];
    expect(clone?.data).toMatchObject({
      status: "idle",
      outputs: [output("old")],
    });
    expect(clone?.data.jobId).toBeUndefined();
    expect(clone?.data.origin).toBeUndefined();
    expect(duplicated.edges[1]).toMatchObject({
      source: clone?.id,
      target: duplicated.nodes[3]?.id,
    });
  });
});

describe("workflow background result synchronization", () => {
  it("adopts the server OpenPencil preview over a late manual preview without discarding canvas edits", () => {
    const draft: WorkflowNode = {
      id: "design",
      type: "open-pencil",
      position: { x: 0, y: 0 },
      width: 400,
      height: 400,
      data: {
        label: "海报",
        designDocumentId: "draft",
        sourceRevision: 2,
        editorMode: "document",
      },
    };
    const local = {
      ...draft,
      position: { x: 120, y: 40 },
      data: {
        ...draft.data,
        previewAssetId: "manual-cover",
        previewRevision: 2,
      },
    };
    const remote = {
      ...draft,
      width: 400,
      height: 200,
      data: {
        ...draft.data,
        previewAssetId: "agent-cover",
        sourceRevision: 3,
        previewRevision: 3,
        aspectRatio: "640:320",
      },
    };
    const unrelated = node("unrelated");
    const localEdit = {
      ...unrelated,
      data: { ...unrelated.data, prompt: "保留" },
    };
    const base = content([draft, unrelated]);
    const merged = mergeWorkflowRemote(
      base,
      content([local, localEdit]),
      content([remote, unrelated]),
    );
    expect(merged.nodes).toEqual([
      { ...remote, position: local.position },
      localEdit,
    ]);
    expect(
      mergeWorkflowRemote(
        base,
        content([localEdit]),
        content([remote, unrelated]),
      ).nodes,
    ).toEqual([localEdit]);
    expect(() =>
      mergeWorkflowRemote(
        base,
        content([local, localEdit]),
        content([{ ...remote, position: { x: 10, y: 0 } }, unrelated]),
      ),
    ).toThrow("画布存在其他修改");
  });

  it("keeps local deletion, positions, parameters and viewport when the server appends a result", () => {
    const base = content([node("keep"), node("delete")]);
    const local = content([
      {
        ...node("keep"),
        position: { x: 180, y: 90 },
        data: { label: "keep", prompt: "edited" },
      },
    ]);
    local.viewport = { x: 20, y: 30, zoom: 0.5 };
    local.backgroundColor = "#d3f256";
    const merged = mergeWorkflowRemote(
      base,
      local,
      content([...(base.nodes as WorkflowNode[]), agent()]),
    );
    expect(merged.nodes.map((item) => item.id)).toEqual(["keep", "agent-job"]);
    expect(merged.nodes[0]).toMatchObject(local.nodes[0] as object);
    expect(merged.nodes[1]).toMatchObject({
      type: "image-input",
      data: { assetId: "asset-job" },
    });
    expect(
      getWorkflowImageItems(merged.nodes as WorkflowNode[]),
    ).toContainEqual(
      expect.objectContaining({ assetId: "asset-job", mimeType: "image/webp" }),
    );
    expect(merged.viewport).toEqual(local.viewport);
    expect(merged.backgroundColor).toBe(local.backgroundColor);
  });
  it("ignores cleaned legacy sources when merging a background append over a local edit", () => {
    const persisted = content([node("keep")]);
    const legacy = {
      ...persisted,
      actions: { cutout: { type: "runninghub", definitionId: "old" } },
    };
    const local = {
      ...content([{ ...node("keep"), position: { x: 5, y: 10 } }]),
      actions: legacy.actions,
    };
    const remote = {
      ...content([...(persisted.nodes as WorkflowNode[]), agent()]),
    };
    expect(workflowContentKey(legacy)).toBe(workflowContentKey(persisted));
    expect(mergeWorkflowRemote(legacy, local, remote).nodes).toEqual([
      ...local.nodes,
      remote.nodes[1],
    ]);
  });
  it("rejects another editor's changes instead of silently overwriting local work", () => {
    const base = content([node("edit")]);
    const local = content([{ ...node("edit"), position: { x: 5, y: 10 } }]);
    const remote = content([
      { ...node("edit"), data: { label: "edit", prompt: "remote" } },
    ]);
    expect(() => mergeWorkflowRemote(base, local, remote)).toThrow(
      "已保留当前编辑",
    );
  });
  it("does not restore a locally deleted result when the completion event is replayed", () => {
    const base = content([agent()]);
    expect(mergeWorkflowRemote(base, content([]), base).nodes).toEqual([]);
  });
  it("rejects a remote background change while local edits are unsaved", () => {
    const base = content([node("edit")]);
    const local = content([{ ...node("edit"), position: { x: 5, y: 10 } }]);
    expect(() =>
      mergeWorkflowRemote(base, local, { ...base, backgroundColor: "#000000" }),
    ).toThrow("已保留当前编辑");
  });
  it("preserves hydrated media during synchronization and resolves preview references to real assets", () => {
    const original = {
      ...node("generate"),
      selected: false,
      data: {
        label: "image",
        outputs: [
          { ...output("job"), imageUrl: "data:image/png;base64,dGVzdA==" },
        ],
        currentOutputId: "output-job",
      },
    };
    const hydrated = reconcileWorkflowNodes(content([original]).nodes, [
      original,
    ]);
    expect(hydrated[0]?.data.outputs?.[0]?.imageUrl).toBe(
      original.data.outputs[0]?.imageUrl,
    );
    const preview: WorkflowNode = {
      id: "preview",
      type: "image-preview",
      position: { x: 1, y: 2 },
      selected: true,
      data: { label: "preview" },
    };
    expect(
      selectedWorkflowImageIds(
        [original, preview],
        [{ id: "edge", source: original.id, target: preview.id }],
      ),
    ).toEqual(["asset-job"]);
    expect(getWorkflowImageItems([original])[0]?.assetId).toBe("asset-job");
  });
});
