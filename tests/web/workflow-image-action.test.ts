import { useSelectionTools } from "@/components/workflow/utils/selection-tools";
import { act, renderHook } from "@testing-library/react";
import { bindingError } from "@zora/addon-runninghub/image-action-binding";
import {
  type Definition,
  type Field,
  type RunningHubSource,
  mappedActionInputs,
} from "@zora/addon-runninghub/workflow";
import { workflowCanvasContentSchema } from "@zora/shared";
import { expect, it } from "vitest";

const field = (slotId: string, kind: Field["kind"]): Field => ({
  slotId,
  label: slotId,
  nodeId: slotId,
  fieldName: slotId,
  classType: "Fixture",
  kind,
  required: true,
});
const definition: Definition = {
  id: "688a9210-ccbd-44c8-a17d-7ab69bbafa50",
  connectionId: "runninghub",
  workflowId: "12",
  revision: 1,
  archived: false,
  name: "Fixture",
  signature: "fixture",
  fields: [
    field("original", "image"),
    field("brush", "image"),
    field("prompt", "text"),
  ],
};
const binding: RunningHubSource = {
  type: "runninghub",
  definitionId: definition.id,
  revision: 1,
  map: {
    image: "original",
    mask: "brush",
    maskFormat: "white-brush",
    params: { prompt: "erase" },
  },
};

it("maps only the configured media slots and validates required parameters", () => {
  const image = "688a9210-ccbd-44c8-a17d-7ab69bbafa51";
  const mask = "688a9210-ccbd-44c8-a17d-7ab69bbafa52";
  expect(mappedActionInputs("erase", binding, definition, image, mask)).toEqual(
    { original: image, brush: mask, prompt: "erase" },
  );
  expect(() =>
    mappedActionInputs(
      "erase",
      { ...binding, map: { ...binding.map, mask: "original" } },
      definition,
      image,
      mask,
    ),
  ).toThrow("蒙版");
  expect(() =>
    mappedActionInputs(
      "erase",
      { ...binding, map: { ...binding.map, params: {} } },
      definition,
      image,
      mask,
    ),
  ).toThrow("prompt");
  expect(
    mappedActionInputs(
      "cutout",
      binding,
      {
        ...definition,
        fields: [definition.fields.at(0), definition.fields.at(2)].filter(
          (field): field is (typeof definition.fields)[number] =>
            field !== undefined,
        ),
      },
      image,
      mask,
    ),
  ).toEqual({ original: image, prompt: "erase" });
});

it("rejects archived, superseded and incompatible field bindings", () => {
  expect(bindingError("erase", binding, [definition])).toBe("");
  expect(
    bindingError("erase", binding, [{ ...definition, archived: true }]),
  ).toContain("失效");
  expect(
    bindingError("erase", binding, [{ ...definition, revision: 2 }]),
  ).toContain("失效");
  expect(
    bindingError("erase", binding, [
      {
        ...definition,
        fields: [field("original", "text"), ...definition.fields.slice(1)],
      },
    ]),
  ).toContain("原图字段");
});

for (const sourceType of ["workflow", "app"] as const) {
  it(`preserves old ${sourceType} source and pending run on canvas read and write`, () => {
    const source = {
      ...binding,
      map: { ...binding.map, params: { prompt: sourceType } },
    };
    const imageAction = {
      kind: "erase",
      sourceNodeId: "original",
      imageAssetId: "688a9210-ccbd-44c8-a17d-7ab69bbafa51",
      maskAssetId: "688a9210-ccbd-44c8-a17d-7ab69bbafa52",
      runKey: "688a9210-ccbd-44c8-a17d-7ab69bbafa53",
    };
    const content = {
      format: "zora-workflow",
      version: 1,
      viewport: { x: 0, y: 0, zoom: 1 },
      nodes: [
        {
          id: "result",
          type: "image-input",
          position: { x: 0, y: 0 },
          data: { label: "结果", imageAction, status: "queued" },
        },
      ],
      edges: [],
      actions: {
        erase: source,
        cutout: { type: "disabled-addon", private: { key: 1 } },
      },
    };
    const saved = workflowCanvasContentSchema.parse(content);
    expect(saved.actions).toEqual(content.actions);
    expect(saved.nodes[0]?.data.imageAction).toEqual(imageAction);
    expect(
      workflowCanvasContentSchema.parse(JSON.parse(JSON.stringify(saved))),
    ).toEqual(saved);
    expect(
      bindingError("erase", saved.actions?.erase, [
        sourceType === "app"
          ? { ...definition, sourceType, webappId: "12" }
          : definition,
      ]),
    ).toBe("");
    expect(
      bindingError("erase", saved.actions?.cutout, [definition]),
    ).toContain("失效");
  });
}

it("pins newly seen image tools before download and preserves an explicit unpin", () => {
  const key = "zora:selection-toolbar-preference";
  localStorage.setItem(
    key,
    JSON.stringify({
      pinned: ["repaint", "download", "crop"],
      showNames: true,
    }),
  );
  const first = renderHook(useSelectionTools);
  try {
    expect(first.result.current.preference.pinned).toEqual([
      "repaint",
      "expand",
      "upscale",
      "decompose",
      "markers",
      "download",
      "crop",
    ]);
    act(() =>
      first.result.current.setPreference({
        pinned: ["repaint", "download", "crop"],
        showNames: true,
      }),
    );
  } finally {
    first.unmount();
  }
  const second = renderHook(useSelectionTools);
  try {
    expect(second.result.current.preference).toMatchObject({
      pinned: ["repaint", "download", "crop"],
      seen: expect.arrayContaining([
        "expand",
        "upscale",
        "markers",
        "relight",
        "multiangle",
      ]),
    });
  } finally {
    second.unmount();
    localStorage.removeItem(key);
  }
});

it("inserts upscale before the already seen decomposition tool", () => {
  const key = "zora:selection-toolbar-preference";
  const { result, unmount } = renderHook(useSelectionTools);
  try {
    const previous = [
      "crop",
      "cutout",
      "erase",
      "repaint",
      "expand",
      "decompose",
      "download",
    ];
    const current = [
      "crop",
      "cutout",
      "erase",
      "repaint",
      "expand",
      "upscale",
      "decompose",
      "markers",
      "download",
    ];
    expect(result.current.preference.pinned).toEqual(current);
    localStorage.setItem(
      key,
      JSON.stringify({ pinned: previous, seen: previous, showNames: false }),
    );
    act(() => window.dispatchEvent(new StorageEvent("storage", { key })));
    expect(result.current.preference.pinned).toEqual(current);
  } finally {
    unmount();
    localStorage.removeItem(key);
  }
});
