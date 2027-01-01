import {
  VISUAL_REFERENCE_LIMIT,
  resolveDefaultVisualImageModel,
  resolveUsableVisualImageModels,
  runVisualImageEdit,
} from "@/components/workflow/hooks/use-visual-image-edit";
import type {
  WorkflowCanvasContextValue,
  WorkflowNode,
} from "@/components/workflow/types";
import {
  type ImageModelInfo,
  createImageGenerationJob,
} from "@/lib/server-api";
import type { Edge } from "@xyflow/react";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/server-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server-api")>()),
  createImageGenerationJob: vi.fn(),
}));

const project = "00100000-0000-4000-8000-000000000001";
const canvas = "00100000-0000-4000-8000-000000000002";
const image = "data:image/png;base64,abcd";
function model(
  id: string,
  maxInputImages: number,
  dedicated = false,
): ImageModelInfo {
  return {
    id,
    model: id,
    displayName: id,
    description: id,
    provider: "fixture",
    imageCapabilities: {
      maxInputImages,
      maxOutputs: 1,
      resolutions: [],
      qualities: [],
      outputFormats: ["png"],
      aspectRatios: ["1:1", "4:3", "16:9"],
      inputModes: dedicated ? [] : ["text-to-image", "image-to-image"],
      ...(dedicated ? { layerDecomposition: "dedicated-model" } : {}),
    },
  };
}
const primary = model("local-dual", 2);
const single = model("local-single", 1);
const source: WorkflowNode = {
  id: "original",
  type: "image-input",
  position: { x: 0, y: 0 },
  data: { label: "原图", assetId: "asset" },
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(createImageGenerationJob).mockResolvedValue({
    job: { id: "job", status: "queued" },
  } as Awaited<ReturnType<typeof createImageGenerationJob>>);
});
function fixture(nodes = [source], edges: Edge[] = []) {
  const graph = {
    nodesRef: { current: [...nodes] },
    edgesRef: { current: edges },
    setNodes: vi.fn(),
    setEdges: vi.fn(),
  };
  const options: Parameters<typeof runVisualImageEdit>[0] = {
    graph,
    imageModels: [primary, single],
    accessToken: "token",
    canvas: {
      id: canvas,
      projectId: project,
    } as WorkflowCanvasContextValue["canvas"],
    appendImage: vi.fn((id, data, type, gap) => {
      const origin = graph.nodesRef.current.find((node) => node.id === id);
      graph.nodesRef.current.push({
        id: "result",
        type,
        data,
        position: { x: (origin?.position.x ?? 0) + 320 + gap, y: 0 },
      });
      return "result";
    }),
    persistNow: vi.fn(async () => {}),
    focusNode: vi.fn(),
    commit: vi.fn(),
    updateNodeData: vi.fn(),
  };
  return options;
}
function request(
  overrides: Partial<Parameters<typeof runVisualImageEdit>[1]> = {},
) {
  return {
    sourceNodeId: source.id,
    sourceAssetId: "asset",
    modelId: primary.id,
    label: "按点修改图",
    prompt: "改这里",
    signal: new AbortController().signal,
    prepareReferences: async () => [image, image],
    ...overrides,
  };
}

it("routes to the same configured model and commits one history transition with a legal edge", async () => {
  const options = fixture();
  await runVisualImageEdit(options, request());
  expect(options.appendImage).toHaveBeenCalledWith(
    "original",
    expect.objectContaining({ model: primary.id, status: "queued" }),
    "image-generator",
    32,
  );
  expect(options.graph.edgesRef.current).toMatchObject([
    { source: "original", target: "result" },
  ]);
  expect(createImageGenerationJob).toHaveBeenCalledWith(
    "token",
    expect.objectContaining({
      input_images: [image, image],
      model: primary.id,
      project_id: project,
      canvas_id: canvas,
      node_id: "result",
    }),
  );
  expect(options.updateNodeData).toHaveBeenCalledWith("result", {
    status: "queued",
    jobId: "job",
  });
  expect(options.commit).toHaveBeenCalledTimes(2);
  expect(options.focusNode).toHaveBeenCalledOnce();
});

it("skips ineligible models and prefers the source, then the saved preference, then the catalog", () => {
  const eligible = resolveUsableVisualImageModels([
    model("midjourney", 2),
    model("layers", 1, true),
    model("text-only", 0),
    primary,
    single,
  ]);
  expect(eligible).toEqual([primary, single]);
  expect(
    resolveDefaultVisualImageModel(eligible, single.id, [primary.id]),
  ).toBe(single);
  expect(resolveDefaultVisualImageModel(eligible, "unknown", [single.id])).toBe(
    single,
  );
  expect(resolveDefaultVisualImageModel(eligible)).toBe(primary);
  expect(resolveDefaultVisualImageModel([])).toBeUndefined();
});

it("positions a preview result nearby while wiring to its valid upstream image", async () => {
  const preview = { ...source, id: "preview", type: "image-preview" };
  const upstream = {
    id: "incoming",
    source: source.id,
    target: preview.id,
    sourceHandle: "image",
    targetHandle: "image",
  };
  const options = fixture([source, preview], [upstream]);
  await runVisualImageEdit(
    options,
    request({
      sourceNodeId: preview.id,
      modelId: single.id,
      prepareReferences: async () => [image],
    }),
  );
  expect(options.appendImage).toHaveBeenCalledWith(
    preview.id,
    expect.any(Object),
    "image-generator",
    32,
  );
  expect(options.graph.edgesRef.current.at(-1)).toMatchObject({
    source: source.id,
    target: "result",
  });
});

it("rejects unavailable models, size limits and full canvases before creating any nodes", async () => {
  const options = fixture();
  await expect(
    runVisualImageEdit(options, request({ modelId: "missing" })),
  ).rejects.toThrow("没有可用");
  await expect(
    runVisualImageEdit(
      options,
      request({
        prepareReferences: async () => ["x".repeat(VISUAL_REFERENCE_LIMIT + 1)],
      }),
    ),
  ).rejects.toThrow("24 MB");
  const full = fixture(Array.from({ length: 500 }, () => source));
  await expect(runVisualImageEdit(full, request())).rejects.toThrow("500");
  expect(options.appendImage).not.toHaveBeenCalled();
  expect(full.appendImage).not.toHaveBeenCalled();
});

it("cleans up a pre-submit abort after persistence and records HTTP failures", async () => {
  const options = fixture();
  const cancel = new AbortController();
  vi.mocked(options.persistNow).mockImplementationOnce(async () =>
    cancel.abort(),
  );
  await expect(
    runVisualImageEdit(options, request({ signal: cancel.signal })),
  ).rejects.toThrow();
  expect(options.graph.nodesRef.current).toEqual([source]);
  expect(options.graph.edgesRef.current).toEqual([]);
  expect(createImageGenerationJob).not.toHaveBeenCalled();
  const failed = fixture();
  vi.mocked(createImageGenerationJob).mockRejectedValue(new Error("HTTP 500"));
  await expect(runVisualImageEdit(failed, request())).rejects.toThrow(
    "HTTP 500",
  );
  expect(failed.updateNodeData).toHaveBeenCalledWith(
    "result",
    expect.objectContaining({ status: "failed" }),
  );
});
