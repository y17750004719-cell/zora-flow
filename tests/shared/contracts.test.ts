import { isJobTerminal } from "../../packages/shared/src/job-contracts.js";

import { describe, expect, it } from "vitest";
import type { ZodType } from "zod";

import {
  DEFAULT_RUN_FAILED_MESSAGE,
  type Database,
  backgroundJobSchema,
  canvasVisibleBoundsSchema,
  composeWorkflowPrompt,
  connectedWorkflowImages,
  connectedWorkflowTexts,
  contextStatusSchema,
  createWorkflowCanvasContentSchema,
  errorCodeValues,
  expandPaddingSchema,
  expandResolutionSupport,
  fitRegionSizeToBounds,
  generateCanvasTextRequestSchema,
  generateCanvasTextResponseSchema,
  healthResponseSchema,
  imageBlockSchema,
  imageEraseRequestSchema,
  imageExpandRequestSchema,
  imageRegionEditRequestSchema,
  imageToolModelBindingFor,
  isValidWorkflowConnection,
  normalizeLoomicError,
  normalizeStreamEvent,
  normalizeWorkflowActions,
  resolveImageCapabilitiesForProtocol,
  resolveRegionEditStrategy,
  runCancelResponseSchema,
  runCreateRequestSchema,
  runCreateResponseSchema,
  storedImageRegionEditRequestSchema,
  streamEventSchema,
  workflowActionsSchema,
  workflowCanvasContentSchema,
  workflowCanvasNodeSchema,
  workspaceSettingsResponseSchema,
  workspaceSettingsUpdateRequestSchema,
} from "../../packages/shared/src/index.js";
import * as sharedExports from "../../packages/shared/src/index.js";

describe("@zora/shared contracts", () => {
  it("validates dynamic thinking identifiers and keeps Gemini's native baseline", () => {
    const {
      thinkingEffortSchema,
      chatModelThinkingCapabilitySchema,
      getGeminiThinkingConfig,
    } = sharedExports;
    const efforts = ["max", "ultra", "persistent", "Future_Level-2"];
    expect(
      chatModelThinkingCapabilitySchema.parse({
        supported: true,
        mode: "levels",
        efforts,
        defaultEffort: "ultra",
      }),
    ).toMatchObject({ efforts, defaultEffort: "ultra" });
    for (const effort of ["", "a b", "bad!", "_high", "a".repeat(33)]) {
      expect(thinkingEffortSchema.safeParse(effort).success).toBe(false);
    }
    for (const effort of efforts) {
      expect(getGeminiThinkingConfig("gemini-2.5-flash", true, effort)).toEqual(
        {
          includeThoughts: true,
          thinkingBudget: -1,
        },
      );
    }
  });

  it("validates the saved output marker and persisted download receipt", () => {
    const marker = backgroundJobSchema.pick({ has_saved_output: true });
    for (const value of [true, false, undefined]) {
      expect(marker.parse({ has_saved_output: value })).toEqual({
        has_saved_output: value,
      });
    }
    expect(marker.safeParse({ has_saved_output: "true" }).success).toBe(false);
    const node = (id: string) => ({
      id: "mj",
      type: "midjourney-generator",
      position: { x: 0, y: 0 },
      data: { recoverableDownloadJobId: id },
    });
    const id = "00000000-0000-4000-8000-000000000001";
    expect(
      workflowCanvasNodeSchema.parse(node(id)).data.recoverableDownloadJobId,
    ).toBe(id);
    for (const invalid of ["invalid", id.repeat(100)]) {
      expect(workflowCanvasNodeSchema.safeParse(node(invalid)).success).toBe(
        false,
      );
    }
  });

  it("validates finite visible bounds and passes them through run requests", () => {
    const bounds = { x: -400, y: 20, width: 800, height: 600 };
    expect(canvasVisibleBoundsSchema.parse(bounds)).toEqual(bounds);
    for (const invalid of [
      { ...bounds, width: 0 },
      { ...bounds, height: -1 },
      { ...bounds, height: Number.POSITIVE_INFINITY },
      { ...bounds, x: Number.NaN },
      { ...bounds, y: Number.NEGATIVE_INFINITY },
      { ...bounds, extra: true },
    ])
      expect(canvasVisibleBoundsSchema.safeParse(invalid).success).toBe(false);
    expect(
      runCreateRequestSchema.parse({
        sessionId: "s",
        conversationId: "c",
        prompt: "p",
        canvasVisibleBounds: bounds,
      }).canvasVisibleBounds,
    ).toEqual(bounds);
  });
  it("resolves region editing only from objective input capabilities", () => {
    expect(
      resolveRegionEditStrategy({
        supportsEditMask: true,
        inputModes: ["text-to-image"],
        outputFormats: [],
        qualities: [],
        resolutions: [],
        maxOutputs: 1,
      }),
    ).toBe("mask");
    expect(
      resolveRegionEditStrategy({
        inputModes: ["text-to-image", "image-to-image"],
        maxInputImages: 2,
        outputFormats: [],
        qualities: [],
        resolutions: [],
        maxOutputs: 1,
      }),
    ).toBe("reference-images");
    expect(
      resolveRegionEditStrategy({
        inputModes: ["image-to-image"],
        maxInputImages: 1,
        outputFormats: [],
        qualities: [],
        resolutions: [],
        maxOutputs: 1,
      }),
    ).toBeUndefined();
    expect(resolveRegionEditStrategy(undefined)).toBeUndefined();
  });

  it("preserves image MIME metadata on workflow canvas nodes", () => {
    const content = workflowCanvasContentSchema.parse({
      format: "loomic-workflow",
      version: 1,
      nodes: [
        {
          id: "jpeg",
          type: "image-input",
          position: { x: 0, y: 0 },
          data: { assetId: "asset-jpeg", mimeType: "image/jpeg" },
        },
      ],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(content.nodes[0]?.data.mimeType).toBe("image/jpeg");
  });

  it("uses the same text length boundary for stored nodes and canvas text requests and responses", () => {
    for (const [length, accepted] of [
      [100_000, true],
      [100_001, false],
    ] as const) {
      const text = "x".repeat(length);
      expect(
        workflowCanvasNodeSchema.safeParse({
          id: "text",
          type: "text",
          position: { x: 0, y: 0 },
          data: { text },
        }).success,
      ).toBe(accepted);
      expect(
        generateCanvasTextRequestSchema.safeParse({
          currentText: text,
          upstreamTexts: [{ text }],
        }).success,
      ).toBe(accepted);
      expect(generateCanvasTextResponseSchema.safeParse({ text }).success).toBe(
        accepted,
      );
    }
  });

  it("preserves an independent expand binding through workspace normalization", () => {
    const expand = {
      type: "model",
      connectionId: "relay/images",
      modelId: "outpaint",
    };
    expect(normalizeWorkflowActions({})).toBeUndefined();
    expect(
      normalizeWorkflowActions(workflowActionsSchema.parse({ expand })),
    ).toEqual({ expand });
    expect(
      workflowActionsSchema.parse({ repaint: expand }).expand,
    ).toBeUndefined();
    const model = {
      id: "relay/images:outpaint",
      providerId: "relay",
      connectionId: "images",
      model: "outpaint",
    };
    expect(imageToolModelBindingFor(model, "expand")).toBeUndefined();
    expect(
      imageToolModelBindingFor(
        {
          ...model,
          imageCapabilities: {
            outputFormats: ["png"],
            qualities: [],
            resolutions: [],
            inputModes: ["text-to-image", "image-to-image"],
            maxInputImages: 2,
            maxOutputs: 1,
          },
        },
        "expand",
      ),
    ).toEqual({ connectionId: "relay/images", modelId: "outpaint" });
  });

  it("accepts positive integral padding and forbids uploaded expand masks", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const expand = { left: 0, top: 32, right: 16384, bottom: 0 };
    const request = {
      operation: "expand",
      canvasId: id,
      sourceNodeId: "input",
      nodeId: "placeholder",
      imageAssetId: id,
      binding: { connectionId: "relay/images", modelId: "outpaint" },
      requestId: id,
      expand,
    };
    expect(imageExpandRequestSchema.parse(request)).toEqual({
      ...request,
      note: "",
    });
    expect(
      imageExpandRequestSchema.safeParse({ ...request, selectionAssetId: id })
        .success,
    ).toBe(false);
    for (const resolution of ["2k", "4k"]) {
      expect(
        imageExpandRequestSchema.parse({ ...request, resolution }).resolution,
      ).toBe(resolution);
    }
    expect(
      imageExpandRequestSchema.safeParse({ ...request, resolution: "8k" })
        .success,
    ).toBe(false);
    for (const invalid of [
      { ...expand, right: 16385 },
      { ...expand, top: -1 },
      { ...expand, top: 0.5 },
      { left: 0, right: 0, top: 0, bottom: 0 },
      { ...expand, other: 1 },
    ]) {
      expect(expandPaddingSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("checks discrete tiers before custom bounds and exact sizes", () => {
    const capabilities = {
      outputFormats: ["png"] as const,
      qualities: [],
      resolutions: ["auto"],
      inputModes: ["image-to-image"] as const,
      maxOutputs: 1,
    };
    const customSize = { maxEdge: 3840, maxArea: 8_294_400 };
    const exactSizes = ["2048x2048", "3072x2048"];
    expect(expandResolutionSupport()).toEqual({
      supports2k: true,
      supports4k: false,
    });
    expect(
      expandResolutionSupport({ ...capabilities, customSize }).supports4k,
    ).toBe(true);
    expect(
      expandResolutionSupport({
        ...capabilities,
        resolutions: ["2k"],
        customSize,
        exactSizes,
      }).supports4k,
    ).toBe(false);
    expect(
      expandResolutionSupport({ ...capabilities, resolutions: ["4K"] })
        .supports4k,
    ).toBe(true);
    expect(
      expandResolutionSupport({
        ...capabilities,
        customSize: { ...customSize, maxArea: 8_294_399 },
        exactSizes,
      }).supports4k,
    ).toBe(false);
    expect(
      expandResolutionSupport({
        ...capabilities,
        customSize: { ...customSize, maxEdge: 3839 },
      }).supports4k,
    ).toBe(false);
    expect(
      expandResolutionSupport({ ...capabilities, exactSizes }).supports4k,
    ).toBe(true);
    expect(
      expandResolutionSupport({ ...capabilities, exactSizes: ["3071x2048"] })
        .supports4k,
    ).toBe(false);
  });

  it("fits region size to aligned provider bounds and falls back outside supported ratios", () => {
    const bounds = {
      maxEdge: 3840,
      minArea: 655_360,
      maxArea: 8_294_400,
      minRatio: 1 / 3,
      maxRatio: 3,
    };
    expect(fitRegionSizeToBounds(1280, 800, bounds)).toEqual({
      width: 1280,
      height: 800,
    });
    expect(fitRegionSizeToBounds(4096, 1, bounds)).toBeUndefined();
    expect(
      fitRegionSizeToBounds(1, 14, { ...bounds, maxEdge: 32 }),
    ).toBeUndefined();
    expect(fitRegionSizeToBounds(3040, 800, bounds)).toBeUndefined();
    for (const [width, height] of [
      [64, 64],
      [4096, 4096],
      [96, 288],
      [3072, 1024],
    ] as const) {
      const result = fitRegionSizeToBounds(width, height, bounds);
      expect(result).toBeDefined();
      if (!result) throw new Error("No fitted size");
      expect((result.width % 16) + (result.height % 16)).toBe(0);
      expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(
        bounds.maxEdge,
      );
      expect(result.width * result.height).toBeGreaterThanOrEqual(
        bounds.minArea,
      );
      expect(result.width * result.height).toBeLessThanOrEqual(bounds.maxArea);
      expect(result.width / result.height).toBeCloseTo(width / height, 1);
    }
  });

  it("accepts independent agent and tool settings updates and explicit tool clearing", () => {
    const erase = {
      type: "model",
      connectionId: "provider/image",
      modelId: "image-1",
    };
    expect(
      workspaceSettingsUpdateRequestSchema.parse({ defaultModel: "agent-1" }),
    ).toEqual({ defaultModel: "agent-1" });
    expect(
      workspaceSettingsUpdateRequestSchema.parse({ imageActions: { erase } }),
    ).toEqual({ imageActions: { erase } });
    expect(
      workspaceSettingsUpdateRequestSchema.parse({ imageActions: {} }),
    ).toEqual({ imageActions: {} });
    expect(workspaceSettingsUpdateRequestSchema.safeParse({}).success).toBe(
      false,
    );
    expect(
      workspaceSettingsUpdateRequestSchema.safeParse({ imageActions: null })
        .success,
    ).toBe(false);
    expect(
      workspaceSettingsResponseSchema.parse({
        settings: { defaultModel: "agent-1" },
      }),
    ).toEqual({ settings: { defaultModel: "agent-1" } });
  });

  it("rejects reversed, duplicate, cyclic and excessive workflow image connections", () => {
    const nodes = [
      { id: "input", type: "image-input" },
      { id: "a", type: "image-generator" },
      { id: "b", type: "image-generator" },
      { id: "preview", type: "image-preview" },
      { id: "video", type: "video-generator" },
      ...Array.from({ length: 15 }, (_, index) => ({
        id: `image-${index}`,
        type: "image-input",
      })),
    ];
    expect(
      isValidWorkflowConnection(nodes, [], { source: "input", target: "a" }),
    ).toBe(true);
    expect(
      isValidWorkflowConnection(nodes, [], { source: "a", target: "input" }),
    ).toBe(false);
    expect(
      isValidWorkflowConnection(nodes, [], { source: "preview", target: "a" }),
    ).toBe(false);
    expect(
      isValidWorkflowConnection(nodes, [{ source: "input", target: "a" }], {
        source: "input",
        target: "a",
      }),
    ).toBe(false);
    expect(
      isValidWorkflowConnection(nodes, [{ source: "a", target: "b" }], {
        source: "b",
        target: "a",
      }),
    ).toBe(false);
    expect(
      isValidWorkflowConnection(nodes, [{ source: "a", target: "preview" }], {
        source: "b",
        target: "preview",
      }),
    ).toBe(false);
    expect(
      isValidWorkflowConnection(nodes, [], { source: "a", target: "video" }),
    ).toBe(true);
    expect(
      isValidWorkflowConnection(nodes, [], { source: "video", target: "a" }),
    ).toBe(false);
    expect(
      isValidWorkflowConnection(
        nodes,
        [
          { source: "a", target: "video" },
          { source: "b", target: "video" },
        ],
        { source: "input", target: "video" },
      ),
    ).toBe(false);
    const edges = Array.from({ length: 14 }, (_, index) => ({
      source: `image-${index}`,
      target: "a",
    }));
    expect(
      isValidWorkflowConnection(nodes, edges, {
        source: "image-14",
        target: "a",
      }),
    ).toBe(false);
  });

  it("accepts text via the common image input and keeps legacy text links", () => {
    for (const type of ["image-generator", "midjourney-generator"]) {
      const nodes = [
        { id: "src", type: "text" },
        { id: "target", type },
      ];
      for (const targetHandle of ["image", "text"]) {
        expect(
          isValidWorkflowConnection(nodes, [], {
            source: "src",
            sourceHandle: "text",
            target: "target",
            targetHandle,
          }),
        ).toBe(true);
      }
    }
  });

  it("allows a regular image generator to produce a Midjourney lineage result", () => {
    const nodes = [
      { id: "image", type: "image-generator" },
      { id: "result", type: "midjourney-result" },
    ];
    expect(
      isValidWorkflowConnection(nodes, [], {
        source: "image",
        sourceHandle: "image",
        target: "result",
        targetHandle: "lineage",
      }),
    ).toBe(true);
  });

  it("preserves provider receipt-unknown state through workflow serialization", () => {
    const content = workflowCanvasContentSchema.parse({
      format: "loomic-workflow",
      version: 1,
      nodes: [
        {
          id: "image",
          type: "image-generator",
          position: { x: 0, y: 0 },
          data: {
            status: "failed",
            uncertainJobId: "job-unknown",
            error: "可能已提交",
          },
        },
      ],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(content.nodes[0]?.data).toMatchObject({
      status: "failed",
      uncertainJobId: "job-unknown",
      error: "可能已提交",
    });
  });

  it("accepts distinct plugin input handles from the same source", () => {
    const nodes = [
      { id: "input", type: "image-input" },
      { id: "plugin", type: "vendor-workflow" },
    ];
    const first = {
      source: "input",
      target: "plugin",
      sourceHandle: "image",
      targetHandle: "slot-a",
    };
    expect(isValidWorkflowConnection(nodes, [], first)).toBe(true);
    expect(
      isValidWorkflowConnection(nodes, [first], {
        ...first,
        targetHandle: "slot-b",
      }),
    ).toBe(true);
    expect(isValidWorkflowConnection(nodes, [first], first)).toBe(false);
  });

  it("validates text handles, fan-out, quotas, and cycles alongside image edges", () => {
    const nodes = [
      ...Array.from({ length: 15 }, (_, i) => ({
        id: `image-${i}`,
        type: "image-input",
      })),
      ...Array.from({ length: 11 }, (_, i) => ({
        id: `text-${i}`,
        type: "text",
      })),
      { id: "image", type: "image-generator" },
      { id: "video", type: "video-generator" },
      { id: "preview", type: "image-preview" },
      { id: "addon", type: "addon" },
    ];
    const textEdge = (
      source: string,
      target: string,
      targetHandle = "image",
    ) => ({ source, target, sourceHandle: "text", targetHandle });
    const imageEdge = (
      source: string,
      target: string,
      targetHandle = "image",
    ) => ({ source, target, sourceHandle: "image", targetHandle });
    for (const [target, limit] of [
      ["image", 14],
      ["video", 2],
      ["text-10", 8],
    ] as const) {
      const handle = target === "text-10" ? "input" : "image";
      const images = Array.from({ length: limit }, (_, i) =>
        imageEdge(`image-${i}`, target, handle),
      );
      const texts = Array.from({ length: 10 }, (_, i) =>
        textEdge(`text-${i}`, target, handle),
      );
      expect(
        isValidWorkflowConnection(
          nodes,
          images,
          textEdge("text-0", target, handle),
        ),
      ).toBe(true);
      expect(
        isValidWorkflowConnection(
          nodes,
          texts,
          imageEdge(`image-${limit - 1}`, target, handle),
        ),
      ).toBe(true);
      expect(
        isValidWorkflowConnection(
          nodes,
          [...images, ...texts],
          imageEdge(`image-${limit}`, target, handle),
        ),
      ).toBe(false);
      expect(
        isValidWorkflowConnection(
          nodes,
          [...images, ...texts],
          textEdge("text-0", target, handle),
        ),
      ).toBe(false);
    }
    expect(
      isValidWorkflowConnection(
        nodes,
        [textEdge("text-0", "image")],
        textEdge("text-0", "video"),
      ),
    ).toBe(true);
    expect(
      isValidWorkflowConnection(
        nodes,
        Array.from({ length: 10 }, (_, i) => textEdge(`text-${i}`, "image")),
        textEdge("text-10", "image"),
      ),
    ).toBe(false);
    expect(
      isValidWorkflowConnection(nodes, [], textEdge("text-0", "preview")),
    ).toBe(false);
    expect(
      isValidWorkflowConnection(
        nodes,
        [],
        textEdge("text-0", "text-0", "input"),
      ),
    ).toBe(false);
    expect(
      isValidWorkflowConnection(nodes, [], imageEdge("text-0", "image")),
    ).toBe(false);
    expect(
      isValidWorkflowConnection(nodes, [], textEdge("image-0", "image")),
    ).toBe(false);
    expect(
      isValidWorkflowConnection(
        nodes,
        [
          textEdge("text-0", "text-1", "input"),
          textEdge("text-1", "text-2", "input"),
        ],
        textEdge("text-2", "text-0", "input"),
      ),
    ).toBe(false);
    for (const kind of ["text", "any", "image"] as const) {
      const descriptors = [
        { type: "addon", ports: [{ input: "slot", kind, required: false }] },
      ];
      expect(
        isValidWorkflowConnection(
          nodes,
          [],
          textEdge("text-0", "addon", "slot"),
          descriptors,
        ),
      ).toBe(kind !== "image");
      expect(
        isValidWorkflowConnection(
          nodes,
          [],
          imageEdge("image-0", "addon", "slot"),
          descriptors,
        ),
      ).toBe(kind !== "text");
    }
  });

  it("round trips Markdown and retained node data, and composes only ordered text", () => {
    const node = (id: string, type: string, data: object) => ({
      id,
      type,
      data: { label: id, ...data },
      position: { x: 0, y: 0 },
    });
    const content = {
      format: "loomic-workflow",
      version: 1,
      nodes: [
        node("a", "text", { text: " # Hello ", oldField: 42 }),
        node("b", "text", { text: " World " }),
        node("c", "image-generator", {
          referenceTextOrder: ["edge:2", "edge:1"],
        }),
      ],
      edges: [
        {
          id: "1",
          source: "a",
          sourceHandle: "text",
          target: "c",
          targetHandle: "image",
        },
        {
          id: "2",
          source: "b",
          sourceHandle: "text",
          target: "c",
          targetHandle: "image",
        },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const parsed = workflowCanvasContentSchema.parse(content);
    expect(parsed).toMatchObject({ ...content, format: "zora-workflow" });
    const texts = connectedWorkflowTexts(parsed.nodes, parsed.edges, "c");
    expect(connectedWorkflowImages(parsed.nodes, parsed.edges, "c")).toEqual(
      {},
    );
    expect(composeWorkflowPrompt(texts)).toBe("World\n\n# Hello");
    expect(composeWorkflowPrompt([...texts, { text: " " }], " own ")).toBe(
      "World\n\n# Hello\n\nown",
    );
    expect(composeWorkflowPrompt([], " ")).toBe("");
  });

  it("reads legacy workflow format and normalizes it for the next write", () => {
    const parsed = workflowCanvasContentSchema.parse({
      format: "loomic-workflow",
      version: 1,
      nodes: [],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    });
    expect(parsed.format).toBe("zora-workflow");
  });

  it("validates plugin handles from supplied node descriptors", () => {
    const schema = createWorkflowCanvasContentSchema([
      {
        type: "vendor-workflow",
        produces: "both",
        getPorts: (node) =>
          Array.isArray(node.data?.workflowFields)
            ? (
                node.data.workflowFields as {
                  slotId: string;
                }[]
              ).map((field) => ({
                input: field.slotId,
                kind: "image" as const,
                required: false,
              }))
            : [],
        maxInputs: 1,
      },
    ]);
    const content = {
      format: "loomic-workflow",
      version: 1,
      nodes: [
        {
          id: "input",
          type: "image-input",
          position: { x: 0, y: 0 },
          data: {},
        },
        {
          id: "workflow",
          type: "vendor-workflow",
          position: { x: 1, y: 0 },
          data: { workflowFields: [{ slotId: "slot-a" }] },
        },
      ],
      edges: [
        {
          id: "edge",
          source: "input",
          target: "workflow",
          sourceHandle: "image",
          targetHandle: "slot-a",
        },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };

    expect(schema.safeParse(content).success).toBe(true);
    expect(
      schema.safeParse({
        ...content,
        edges: [{ ...content.edges[0], targetHandle: "unknown" }],
      }).success,
    ).toBe(false);
  });

  it("validates workflow graph references and unique IDs", () => {
    const content = {
      format: "loomic-workflow",
      version: 1,
      nodes: [
        {
          id: "input",
          type: "image-input",
          position: { x: 0, y: 0 },
          data: {},
        },
        {
          id: "generator",
          type: "image-generator",
          position: { x: 1, y: 2 },
          data: {},
        },
      ],
      edges: [
        {
          id: "edge",
          source: "input",
          target: "generator",
          sourceHandle: "image",
          targetHandle: "image",
        },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };

    expect(workflowCanvasContentSchema.safeParse(content).success).toBe(true);
    expect(
      workflowCanvasContentSchema.safeParse({
        ...content,
        backgroundColor: "#d3f256",
      }).success,
    ).toBe(true);
    expect(
      workflowCanvasContentSchema.safeParse({
        ...content,
        backgroundColor: "url(javascript:alert(1))",
      }).success,
    ).toBe(false);
    expect(
      workflowCanvasContentSchema.safeParse({
        ...content,
        edges: [{ ...content.edges[0], target: "missing" }],
      }).success,
    ).toBe(false);
    expect(
      workflowCanvasContentSchema.safeParse({
        ...content,
        nodes: [content.nodes[0], { ...content.nodes[1], id: "input" }],
      }).success,
    ).toBe(false);
  });

  it("preserves unknown plugin node data and validates declared ports", () => {
    const content = {
      format: "loomic-workflow",
      version: 1,
      nodes: [
        {
          id: "generator",
          type: "vendor-workflow",
          position: { x: 0, y: 0 },
          data: { label: "Workflow", pluginField: { retained: true } },
        },
        {
          id: "preview",
          type: "image-preview",
          position: { x: 10, y: 10 },
          data: { label: "Preview" },
        },
      ],
      edges: [
        {
          id: "edge",
          source: "generator",
          target: "preview",
          sourceHandle: "image",
          targetHandle: "image",
        },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    expect(
      workflowCanvasContentSchema.parse(content).nodes[0]?.data,
    ).toMatchObject({
      pluginField: { retained: true },
    });
    expect(
      isValidWorkflowConnection(
        content.nodes,
        [],
        {
          source: "generator",
          target: "preview",
          sourceHandle: "image",
          targetHandle: "image",
        },
        [{ type: "vendor-workflow", produces: "image", ports: [] }],
      ),
    ).toBe(true);
  });

  it("validates metering events without requiring new fields on legacy completions", () => {
    const timestamp = "2026-11-04T00:00:00Z";
    const base = { type: "run.completed", runId: "run", timestamp };
    expect(streamEventSchema.parse(base)).toEqual(base);
    const performance = {
      requestCount: 1,
      usageSampleCount: 1,
      requests: [{ kind: "subagent", latencyMs: 20 }],
      toolLatencies: {},
      toolTotalMs: 0,
      toolWallTimeMs: 0,
    };
    expect(streamEventSchema.parse({ ...base, performance })).toMatchObject({
      performance,
    });
    expect(
      streamEventSchema.safeParse({
        ...base,
        performance: { ...performance, toolWallTimeMs: -1 },
      }).success,
    ).toBe(false);
    expect(
      streamEventSchema.safeParse({
        ...base,
        performance: {
          ...performance,
          requests: Array(21).fill(performance.requests[0]),
        },
      }).success,
    ).toBe(false);
  });
  it("preserves local context policy through stream events and accepts old snapshots", () => {
    const legacy = {
      route: "gateway/chat:model",
      tokens: 90000,
      source: "estimate",
      capacitySource: "unknown",
      inputBudget: 120000,
      outputReserve: 8192,
      updatedAt: "2026-11-04T00:00:00Z",
    };
    expect(contextStatusSchema.parse(legacy)).toEqual(legacy);
    const status = {
      ...legacy,
      capacity: 256000,
      userLimit: 256000,
      thresholdRatio: 0.8,
      limitedByUser: true,
      inputBudget: 204800,
    };
    expect(
      streamEventSchema.parse({
        type: "context.updated",
        runId: "run",
        status,
        timestamp: legacy.updatedAt,
      }),
    ).toMatchObject({ status });
    expect(contextStatusSchema.parse(status).modelCapacity).toBeUndefined();
    expect(
      contextStatusSchema.parse({ ...status, modelCapacity: 1048576 })
        .modelCapacity,
    ).toBe(1048576);
    for (const invalid of [
      { userLimit: 0 },
      { modelCapacity: -1 },
      { thresholdRatio: 0 },
      { thresholdRatio: 1.1 },
    ])
      expect(
        contextStatusSchema.safeParse({ ...status, ...invalid }).success,
      ).toBe(false);
  });

  it("accepts every supported image source and rejects unknown sources", () => {
    for (const source of ["upload", "canvas-ref", "generated"]) {
      expect(
        imageBlockSchema.parse({
          type: "image",
          assetId: "asset-1",
          url: "https://cdn.example/image.png",
          mimeType: "image/png",
          source,
        }).source,
      ).toBe(source);
    }
    expect(
      imageBlockSchema.safeParse({
        type: "image",
        assetId: "asset-1",
        url: "https://cdn.example/image.png",
        mimeType: "image/png",
        source: "unknown",
      }).success,
    ).toBe(false);
  });

  it("shares the health response schema for server and web", () => {
    const parsed = healthResponseSchema.parse({
      ok: true,
      service: "zora-server",
      version: "0.1.0",
    });

    expect(parsed.ok).toBe(true);
    expect(parsed.service).toBe("zora-server");
  });

  it.each([
    {
      name: "accepts canvasId as optional field",
      input: {
        prompt: "Hello",
        canvasId: "canvas-1",
      },
      verify(result: ReturnType<typeof runCreateRequestSchema.parse>) {
        expect(result.canvasId).toBe("canvas-1");
      },
    },
    {
      name: "succeeds without canvasId (backward compat)",
      input: {
        prompt: "Hello",
      },
      verify(result: ReturnType<typeof runCreateRequestSchema.parse>) {
        expect(result.canvasId).toBeUndefined();
        expect(result.canvasVisibleBounds).toBeUndefined();
      },
    },
    {
      name: "accepts optional attachments in run creation",
      input: {
        prompt: "Analyze this image",
        attachments: [
          {
            assetId: "asset-123",
            url: "https://example.com/image.png",
            mimeType: "image/png",
          },
        ],
      },
      verify(result: ReturnType<typeof runCreateRequestSchema.parse>) {
        expect(result.attachments).toHaveLength(1);
        expect(result.attachments?.[0]?.assetId).toBe("asset-123");
      },
    },
    {
      name: "accepts optional image generation preference in run creation",
      input: {
        prompt: "Generate a campaign key visual",
        imageGenerationPreference: {
          mode: "manual",
          models: [
            "google/nano-banana-2",
            "black-forest-labs/flux-kontext-pro",
          ],
        },
      },
      verify(result: ReturnType<typeof runCreateRequestSchema.parse>) {
        expect(result.imageGenerationPreference?.mode).toBe("manual");
        expect(result.imageGenerationPreference?.models).toEqual([
          "google/nano-banana-2",
        ]);
      },
    },
    {
      name: "accepts optional mentions in run creation",
      input: {
        prompt: "参考品牌资产生成一张海报",
        mentions: [
          {
            mentionType: "image-model",
            id: "google/nano-banana-2",
            label: "Nano Banana 2",
          },
          {
            mentionType: "brand-kit-asset",
            id: "brand-logo-1",
            label: "Zora 主 Logo",
            assetType: "logo",
            fileUrl: "https://example.com/logo.png",
          },
        ],
      },
      verify(result: ReturnType<typeof runCreateRequestSchema.parse>) {
        expect(result.mentions).toHaveLength(2);
        expect(result.mentions?.[0]?.mentionType).toBe("image-model");
        expect(result.mentions?.[1]).toMatchObject({
          mentionType: "brand-kit-asset",
          assetType: "logo",
          fileUrl: "https://example.com/logo.png",
        });
      },
    },
  ])("$name", ({ input, verify }) => {
    verify(
      runCreateRequestSchema.parse({
        sessionId: "session-1",
        conversationId: "conv-1",
        ...input,
      }),
    );
  });

  it("accepts sessionId and conversationId for run creation", () => {
    const request = runCreateRequestSchema.parse({
      sessionId: "session_123",
      conversationId: "conversation_123",
      prompt: "Create a new storyboard outline",
    });

    const response = runCreateResponseSchema.parse({
      runId: "run_123",
      sessionId: request.sessionId,
      conversationId: request.conversationId,
      status: "accepted",
    });

    expect(request.sessionId).toBe("session_123");
    expect(response.status).toBe("accepted");
  });

  it("rejects run creation without a real sessionId", () => {
    expect(() =>
      runCreateRequestSchema.parse({
        conversationId: "conversation_123",
        prompt: "Create a new storyboard outline",
      }),
    ).toThrow();
  });

  it("shares a stable cancel response schema", () => {
    const parsed = runCancelResponseSchema.parse({
      runId: "run_123",
      status: "canceling",
    });

    expect(parsed.status).toBe("canceling");
  });

  it("shares the viewer bootstrap contract for GET /api/viewer", () => {
    const viewerResponseSchema = getExportedSchema("viewerResponseSchema");

    const parsed = viewerResponseSchema.parse({
      profile: {
        id: "user_123",
        email: "maker@zora.test",
        displayName: "Zora Maker",
        avatarUrl: "https://example.com/avatar.png",
      },
      workspace: {
        id: "workspace_123",
        name: "Zora Maker",
        type: "personal",
        ownerUserId: "user_123",
      },
      membership: {
        workspaceId: "workspace_123",
        userId: "user_123",
        role: "owner",
      },
    });

    expect(parsed.profile.id).toBe("user_123");
    expect(parsed.workspace.ownerUserId).toBe("user_123");
    expect(parsed.membership.workspaceId).toBe("workspace_123");
  });

  it("shares project list and create contracts for GET/POST /api/projects", () => {
    const projectListResponseSchema = getExportedSchema(
      "projectListResponseSchema",
    );
    const projectCreateRequestSchema = getExportedSchema(
      "projectCreateRequestSchema",
    );
    const projectCreateResponseSchema = getExportedSchema(
      "projectCreateResponseSchema",
    );

    const createRequest = projectCreateRequestSchema.parse({
      name: "Brand System",
      description: "Primary workspace project",
    });

    const parsedList = projectListResponseSchema.parse({
      projects: [
        {
          id: "project_123",
          name: createRequest.name,
          slug: "brand-system",
          description: createRequest.description,
          workspace: {
            id: "workspace_123",
            name: "Zora Maker",
            type: "personal",
            ownerUserId: "user_123",
          },
          primaryCanvas: {
            id: "canvas_123",
            name: "Main Canvas",
            isPrimary: true,
          },
          createdAt: "2026-03-23T12:00:00.000Z",
          updatedAt: "2026-03-23T12:00:00.000Z",
        },
      ],
    });
    const createdProject = projectCreateResponseSchema.parse({
      project: parsedList.projects[0],
    });

    expect(parsedList.projects[0].id).toBe("project_123");
    expect(parsedList.projects[0].workspace.ownerUserId).toBe("user_123");
    expect(parsedList.projects[0].primaryCanvas.id).toBe("canvas_123");
    expect(createdProject.project.primaryCanvas.isPrimary).toBe(true);
  });

  it("shares stable unauthenticated and application error payloads", () => {
    const unauthenticatedErrorResponseSchema = getExportedSchema(
      "unauthenticatedErrorResponseSchema",
    );
    const applicationErrorResponseSchema = getExportedSchema(
      "applicationErrorResponseSchema",
    );

    const unauthenticated = unauthenticatedErrorResponseSchema.parse({
      error: {
        code: "unauthorized",
        message: "Authentication is required.",
      },
    });
    const applicationError = applicationErrorResponseSchema.parse({
      error: {
        code: "project_create_failed",
        message: "Unable to create project.",
      },
    });

    expect(unauthenticated.error.code).toBe("unauthorized");
    expect(JSON.parse(JSON.stringify(applicationError))).toEqual(
      applicationError,
    );
    for (const code of [
      "invalid_request",
      "provider_not_configured",
      "service_unavailable",
    ]) {
      expect(
        applicationErrorResponseSchema.parse({
          error: { code, message: "Request failed." },
        }).error.code,
      ).toBe(code);
    }
  });

  it("rejects an empty project name in project create requests", () => {
    const projectCreateRequestSchema = getExportedSchema(
      "projectCreateRequestSchema",
    );

    expect(() =>
      projectCreateRequestSchema.parse({
        name: "",
      }),
    ).toThrow();
  });

  it("rejects a whitespace-only project name", () => {
    const schema = getExportedSchema("projectCreateRequestSchema");
    const result = schema.safeParse({ name: "   " });
    expect(result.success).toBe(false);
  });

  it("trims a valid project name", () => {
    const schema = getExportedSchema("projectCreateRequestSchema");
    const result = schema.safeParse({ name: "  My Project  " });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.name).toBe("My Project");
    }
  });

  it("trims a valid project description", () => {
    const schema = getExportedSchema("projectCreateRequestSchema");
    const result = schema.safeParse({
      name: "Test",
      description: "  Some desc  ",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.description).toBe("Some desc");
    }
  });

  it("rejects a project response without primary canvas metadata", () => {
    const projectListResponseSchema = getExportedSchema(
      "projectListResponseSchema",
    );

    expect(() =>
      projectListResponseSchema.parse({
        projects: [
          {
            id: "project_123",
            name: "Brand System",
            slug: "brand-system",
            description: "Primary workspace project",
            workspace: {
              id: "workspace_123",
              name: "Zora Maker",
              type: "personal",
              ownerUserId: "user_123",
            },
            createdAt: "2026-03-23T12:00:00.000Z",
            updatedAt: "2026-03-23T12:00:00.000Z",
          },
        ],
      }),
    ).toThrow();
  });

  it("rejects invalid application error codes", () => {
    const applicationErrorResponseSchema = getExportedSchema(
      "applicationErrorResponseSchema",
    );

    expect(() =>
      applicationErrorResponseSchema.parse({
        error: {
          code: "database_exploded",
          message: "Unexpected failure.",
        },
      }),
    ).toThrow();
  });

  it("includes the required minimum stream event union", () => {
    const eventTypes = [
      "run.started",
      "message.delta",
      "tool.started",
      "tool.completed",
      "run.canceled",
      "run.completed",
      "run.failed",
    ];

    for (const type of eventTypes) {
      expect(() => {
        switch (type) {
          case "run.started":
            streamEventSchema.parse({
              type,
              runId: "run_123",
              sessionId: "session_123",
              conversationId: "conversation_123",
              timestamp: "2026-03-23T12:00:00.000Z",
            });
            break;
          case "message.delta":
            streamEventSchema.parse({
              type,
              runId: "run_123",
              messageId: "message_123",
              delta: "hello",
              timestamp: "2026-03-23T12:00:00.000Z",
            });
            break;
          case "tool.started":
            streamEventSchema.parse({
              type,
              runId: "run_123",
              toolCallId: "tool_123",
              toolName: "example_tool",
              timestamp: "2026-03-23T12:00:00.000Z",
            });
            break;
          case "tool.completed":
            streamEventSchema.parse({
              type,
              runId: "run_123",
              toolCallId: "tool_123",
              toolName: "example_tool",
              outputSummary: "done",
              timestamp: "2026-03-23T12:00:00.000Z",
            });
            break;
          case "run.completed":
            streamEventSchema.parse({
              type,
              runId: "run_123",
              timestamp: "2026-03-23T12:00:00.000Z",
            });
            break;
          case "run.canceled":
            streamEventSchema.parse({
              type,
              runId: "run_123",
              timestamp: "2026-03-23T12:00:00.000Z",
            });
            break;
          case "run.failed":
            streamEventSchema.parse({
              type,
              runId: "run_123",
              error: {
                code: "run_failed",
                message: "The run failed.",
              },
              timestamp: "2026-03-23T12:00:00.000Z",
            });
            break;
          default:
            throw new Error(`Unexpected event type: ${type}`);
        }
      }).not.toThrow();
    }
  });

  it("normalizes malformed run failure errors at the event boundary", () => {
    expect(normalizeLoomicError({})).toEqual({
      code: "run_failed",
      message: DEFAULT_RUN_FAILED_MESSAGE,
    });
    expect(normalizeLoomicError(undefined)).toEqual({
      code: "run_failed",
      message: DEFAULT_RUN_FAILED_MESSAGE,
    });
    expect(normalizeLoomicError(new Error("direct error"))).toEqual({
      code: "run_failed",
      message: "direct error",
    });
    expect(
      normalizeLoomicError(JSON.parse(JSON.stringify(new Error("lost")))),
    ).toEqual({
      code: "run_failed",
      message: DEFAULT_RUN_FAILED_MESSAGE,
    });
    expect(
      normalizeLoomicError({ code: "run_failed", message: "   " }),
    ).toEqual({
      code: "run_failed",
      message: DEFAULT_RUN_FAILED_MESSAGE,
    });
    expect(
      normalizeLoomicError({ code: "unknown", message: "invalid code" }),
    ).toEqual({
      code: "run_failed",
      message: DEFAULT_RUN_FAILED_MESSAGE,
    });
    expect(
      normalizeLoomicError({
        code: "run_failed",
        message: "  provider failed  ",
      }),
    ).toEqual({ code: "run_failed", message: "provider failed" });
    expect(
      normalizeLoomicError({
        code: "run_failed",
        message:
          "当前供应商 Key 或分组不支持 Responses 工具调用，请联系供应商切换到支持 Responses 的路由。",
      }).message,
    ).toContain("不支持 Responses 工具调用");
  });

  it("repairs malformed run.failed events while rejecting other malformed events", () => {
    const repaired = normalizeStreamEvent({
      type: "run.failed",
      runId: "run_123",
      timestamp: "2026-03-23T12:00:00.000Z",
      error: {},
    });

    expect(repaired).toMatchObject({
      type: "run.failed",
      error: {
        code: "run_failed",
        message: DEFAULT_RUN_FAILED_MESSAGE,
      },
    });
    expect(
      normalizeStreamEvent({
        type: "run.failed",
        runId: "run_123",
        timestamp: "2026-03-23T12:00:00.000Z",
      }),
    ).toMatchObject({
      type: "run.failed",
      error: { code: "run_failed", message: DEFAULT_RUN_FAILED_MESSAGE },
    });
    expect(
      normalizeStreamEvent({
        type: "tool.started",
        runId: "run_123",
        timestamp: "2026-03-23T12:00:00.000Z",
      }),
    ).toBeNull();
    expect(
      normalizeStreamEvent({
        type: "run.completed",
        runId: "run_123",
        timestamp: "2026-03-23T12:00:00.000Z",
      }),
    ).toMatchObject({ type: "run.completed", runId: "run_123" });
  });

  it("keeps stable messageId and toolCallId correlation fields", () => {
    const updated = {
      type: "tool.updated",
      runId: "run_123",
      timestamp: "2026-03-23T12:00:00.000Z",
      toolCallId: "tool_123",
      toolName: "web_search",
      input: { query: "news" },
    };
    expect(normalizeStreamEvent(updated)).toMatchObject(updated);
    expect(normalizeStreamEvent({ ...updated, input: undefined })).toBeNull();
    const messageEvent = streamEventSchema.parse({
      type: "message.delta",
      runId: "run_123",
      messageId: "message_123",
      delta: "hello",
      timestamp: "2026-03-23T12:00:00.000Z",
    });

    const toolEvent = streamEventSchema.parse({
      type: "tool.completed",
      runId: "run_123",
      toolCallId: "tool_123",
      toolName: "project_search",
      outputSummary: "Matched 2 files",
      timestamp: "2026-03-23T12:00:01.000Z",
    });

    if (messageEvent.type !== "message.delta") {
      throw new Error("Expected message.delta event.");
    }

    if (toolEvent.type !== "tool.completed") {
      throw new Error("Expected tool.completed event.");
    }

    expect(messageEvent.messageId).toBe("message_123");
    expect(toolEvent.toolCallId).toBe("tool_123");
  });

  it("requires correlation fields for message and tool lifecycle events", () => {
    expect(() =>
      streamEventSchema.parse({
        type: "message.delta",
        runId: "run_123",
        delta: "hello",
        timestamp: "2026-03-23T12:00:00.000Z",
      }),
    ).toThrow();

    expect(() =>
      streamEventSchema.parse({
        type: "tool.completed",
        runId: "run_123",
        toolName: "project_search",
        outputSummary: "Matched 2 files",
        timestamp: "2026-03-23T12:00:01.000Z",
      }),
    ).toThrow();
  });

  it("exports stable error codes that serialize as plain JSON", () => {
    expect(errorCodeValues).toEqual([
      "invalid_request",
      "run_not_found",
      "run_conflict",
      "run_failed",
      "tool_failed",
      "agent_runner_rate_limited",
      "agent_runner_overloaded",
    ]);
    expect(JSON.parse(JSON.stringify(errorCodeValues))).toEqual(
      errorCodeValues,
    );
  });

  it("keeps run creation response stable for clients while hiding checkpoint internals", () => {
    const response = runCreateResponseSchema.parse({
      runId: "run_123",
      sessionId: "session_123",
      conversationId: "conversation_123",
      status: "accepted",
      checkpointId: "checkpoint_123",
      checkpointNamespace: "root",
    });

    expect(response).toEqual({
      runId: "run_123",
      sessionId: "session_123",
      conversationId: "conversation_123",
      status: "accepted",
    });
  });
});

type AssertTrue<T extends true> = T;
type Extends<T, U> = [T] extends [U] ? true : false;

const chatSessionRowSupportsServerOwnedThreadId: AssertTrue<
  Extends<
    Database["public"]["Tables"]["chat_sessions"]["Row"],
    { thread_id: string | null }
  >
> = true;

const agentRunsRowTracksSessionAndThread: AssertTrue<
  Extends<
    Database["public"]["Tables"]["agent_runs"]["Row"],
    {
      session_id: string;
      thread_id: string;
      status: string;
      created_at: string;
      completed_at: string | null;
      error_code: string | null;
      error_message: string | null;
    }
  >
> = true;

void chatSessionRowSupportsServerOwnedThreadId;
void agentRunsRowTracksSessionAndThread;

function getExportedSchema(name: string): ZodType {
  const candidate = (sharedExports as Record<string, unknown>)[name];

  expect(candidate, `${name} export is missing`).toBeDefined();

  if (
    !candidate ||
    typeof candidate !== "object" ||
    !("parse" in candidate) ||
    typeof candidate.parse !== "function"
  ) {
    throw new Error(`${name} is not a Zod schema export.`);
  }

  return candidate as ZodType;
}

it.each([
  ["image_generation", "failed", 1, true],
  ["video_generation", "failed", 1, false],
  ["workflow_run", "failed", 1, false],
  ["video_generation", "failed", 3, true],
  ["workflow_run", "succeeded", 1, true],
  ["workflow_run", "canceled", 1, true],
  ["workflow_run", "dead_letter", 1, true],
  ["image_generation", "running", 1, false],
] as const)(
  "checks terminal state for %s %s (attempt %s)",
  (job_type, status, attempt_count, expected) => {
    expect(
      isJobTerminal({ job_type, status, attempt_count, max_attempts: 3 }),
    ).toBe(expected);
  },
);

const regionEditFixtureId = "2ff0d26e-5c82-4d81-8224-22dbdaa10f80";
const input = {
  canvasId: regionEditFixtureId,
  sourceNodeId: "source",
  imageAssetId: regionEditFixtureId,
  selectionAssetId: regionEditFixtureId,
  binding: { connectionId: "provider/protocol", modelId: "model" },
  requestId: regionEditFixtureId,
};

describe("image region editing", () => {
  it("requires an operation for new requests and reads old receipts as erase", () => {
    const legacy = imageEraseRequestSchema.parse(input);
    expect(imageRegionEditRequestSchema.safeParse(input).success).toBe(false);
    expect(
      imageEraseRequestSchema.safeParse({ ...input, operation: "repaint" })
        .success,
    ).toBe(false);
    expect(storedImageRegionEditRequestSchema.parse(legacy)).toEqual(
      imageRegionEditRequestSchema.parse({ ...input, operation: "erase" }),
    );
  });

  it.each(["erase", "repaint"])(
    "normalizes an optional %s description",
    (operation) => {
      for (const [note, normalized] of [
        [undefined, ""],
        ["", ""],
        ["  \n\t ", ""],
        ["  two\nlines  ", "two\nlines"],
      ]) {
        expect(
          imageRegionEditRequestSchema.parse({ ...input, operation, note })
            .note,
        ).toBe(normalized);
      }
      expect(
        imageRegionEditRequestSchema.safeParse({
          ...input,
          operation,
          note: ` ${"a".repeat(2000)} `,
        }).success,
      ).toBe(true);
      expect(
        imageRegionEditRequestSchema.safeParse({
          ...input,
          operation,
          note: "a".repeat(2001),
        }).success,
      ).toBe(false);
    },
  );
});

it("preserves upscale bindings and gates requests by image input capability", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const binding = { connectionId: "relay/images", modelId: "edit" };
  for (const upscale of [
    { type: "model", ...binding },
    { type: "runninghub", definitionId: id, map: { image: "input" } },
  ]) {
    expect(
      normalizeWorkflowActions(workflowActionsSchema.parse({ upscale })),
    ).toEqual({ upscale });
  }
  const model = {
    id: "relay/images:edit",
    providerId: "relay",
    connectionId: "images",
    model: "edit",
  };
  const capabilityMatrix = [
    { inputModes: ["image-to-image"], maxInputImages: 1 },
    { inputModes: ["image-to-image"], layerDecomposition: "parameter" },
    { inputModes: ["text-to-image"] },
    { inputModes: [], layerDecomposition: "dedicated-model" },
  ] as const;
  for (const [index, imageCapabilities] of capabilityMatrix.entries()) {
    expect(
      imageToolModelBindingFor(
        {
          ...model,
          imageCapabilities: {
            outputFormats: [],
            qualities: [],
            resolutions: [],
            maxOutputs: 1,
            ...imageCapabilities,
          },
        },
        "upscale",
      ),
    ).toEqual(index < 2 ? binding : undefined);
  }
  const request = {
    operation: "upscale",
    canvasId: id,
    sourceNodeId: "input",
    imageAssetId: id,
    binding,
    requestId: id,
    note: "",
  };
  for (const schema of [
    sharedExports.imageUpscaleRequestSchema,
    sharedExports.imageToolRequestSchema,
    sharedExports.storedImageToolRequestSchema,
  ]) {
    expect(schema.parse(request)).toEqual(request);
    expect(schema.parse({ ...request, nodeId: "result" })).toMatchObject({
      nodeId: "result",
    });
    expect(schema.safeParse({ ...request, selectionAssetId: id }).success).toBe(
      false,
    );
  }
});

it.each([
  { backgrounds: undefined },
  { backgrounds: ["opaque"] },
  { backgrounds: ["transparent"] },
] as const)(
  "requires the declared transparent background for cutout (%j)",
  ({ backgrounds }) => {
    const model = "fixture-image";
    const listed = {
      id: `relay/images:${model}`,
      providerId: "relay",
      connectionId: "images",
      model,
      imageCapabilities: {
        ...resolveImageCapabilitiesForProtocol("gpt-image-2", "openai"),
        backgrounds,
      },
    };
    expect(imageToolModelBindingFor(listed, "cutout")).toEqual(
      backgrounds?.some((background) => background === "transparent")
        ? { connectionId: "relay/images", modelId: model }
        : undefined,
    );
  },
);

it("keeps optional timeline phases and identities through the message response", () => {
  const timestamp = "2026-01-01T00:00:00.000Z";
  const phase = {
    type: "message.phase",
    runId: "run",
    messageId: "m",
    phase: "progress",
    timestamp,
  };
  expect(normalizeStreamEvent(phase)).toEqual(phase);
  expect(normalizeStreamEvent({ ...phase, phase: "unknown" })).toBeNull();
  const response = sharedExports.messageListResponseSchema.parse({
    messages: [
      {
        id: "reply",
        role: "assistant",
        content: "准备",
        createdAt: timestamp,
        contentBlocks: [
          {
            type: "text",
            text: "准备",
            phase: "progress",
            sourceMessageId: "m",
          },
        ],
      },
    ],
  });
  expect(response.messages[0]?.contentBlocks).toEqual([
    { type: "text", text: "准备", phase: "progress", sourceMessageId: "m" },
  ]);
  expect(
    sharedExports.textBlockSchema.parse({ type: "text", text: "旧消息" }),
  ).toEqual({ type: "text", text: "旧消息" });
});
