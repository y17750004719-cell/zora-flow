import "@testing-library/jest-dom/vitest";
import assert from "node:assert/strict";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import type { CanvasHost, CanvasNodeUi, NodeDescriptor } from "@zora/addon-sdk";
import type { ReactElement, ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { workflowCanvasFixture } from "./helpers/workflow-canvas-state";
import { getFlow, show } from "./workflow-canvas.fixtures";

const runWithInputs = vi.hoisted(() => vi.fn());
vi.mock("@/providers/generated-addons", async (importOriginal) => {
  const generated =
    await importOriginal<typeof import("@/providers/generated-addons")>();
  const manifest = { id: "fixture-ports", extensions: ["node"] };
  const descriptor: NodeDescriptor = {
    type: "fixture-ports",
    produces: "image",
    ports: [
      { input: "photo", kind: "image", required: false },
      { input: "script", kind: "text", required: false },
      { input: "flexible", kind: "any", required: false },
    ],
  };
  const node = {
    manifest,
    type: descriptor.type,
    descriptor,
    canvasFrame: "generation",
    component: ({
      id,
      host,
      canvasUi,
    }: {
      id: string;
      host: CanvasHost;
      canvasUi: CanvasNodeUi<ReactNode, ReactElement>;
    }) =>
      canvasUi.Generation({
        imageInputs: [],
        options: null,
        canRun: true,
        run: () => host.runNode(id),
      }),
    canvasExtension: {
      runNode: async (host: CanvasHost, node: { id: string }) => {
        runWithInputs(host.resolveIncomingValues(node.id));
      },
    },
  };
  return {
    ...generated,
    discoveredNodes: [...generated.discoveredNodes, node],
    discoveredProviderAddons: [
      ...generated.discoveredProviderAddons,
      { manifest, nodes: [descriptor] },
    ],
  };
});

it("overlays text and any ports beside the grouped image port and resolves each input by field ID", async () => {
  const flow = getFlow();
  show(
    workflowCanvasFixture(
      {},
      {
        nodes: [
          {
            id: "addon",
            type: "fixture-ports",
            position: { x: 200, y: 10 },
            data: { label: "Ports" },
          },
          {
            id: "script",
            type: "text",
            position: { x: 0, y: 0 },
            data: { label: "Script", text: "Use blue" },
          },
          {
            id: "context",
            type: "text",
            position: { x: 0, y: 0 },
            data: { label: "Context", text: "Ocean at dusk" },
          },
          {
            id: "image",
            type: "image-input",
            position: { x: 0, y: 0 },
            data: { label: "Image", assetId: "asset-1" },
          },
        ],
        edges: [],
      },
    ),
  );
  const region = screen.getByRole("region", { name: "addon" });
  const frame = region.querySelector(".workflow-node-frame");
  const grouped = region.querySelector(
    '[data-handleid="__canvas_image_input__"]',
  );
  const preview = region.querySelector(".workflow-generator-preview");
  const script = region.querySelector('[data-handleid="script"]');
  const flexible = region.querySelector('[data-handleid="flexible"]');
  const overlay = script?.parentElement?.parentElement;
  assert(frame && script && flexible && overlay);
  expect(preview?.parentElement).toBe(frame);
  expect(grouped?.parentElement).toBe(frame);
  expect(overlay.parentElement).toBe(frame);
  expect(overlay).toHaveClass(
    "pointer-events-none",
    "absolute",
    "inset-y-0",
    "left-0",
  );
  expect(flexible.parentElement?.parentElement).toBe(overlay);
  expect(script.parentElement).toHaveStyle({ top: "25%" });
  expect(flexible.parentElement).toHaveStyle({ top: "75%" });
  expect(region.querySelector('[data-handleid="photo"]')).toHaveStyle({
    visibility: "hidden",
  });

  for (const [source, sourceHandle, targetHandle] of [
    ["script", "text", "script"],
    ["context", "text", "flexible"],
    ["image", "image", "__canvas_image_input__"],
  ] as const) {
    const connection = { source, sourceHandle, target: "addon", targetHandle };
    expect(flow.props.isValidConnection?.(connection)).toBe(true);
    act(() => flow.props.onConnect?.(connection));
  }
  expect(flow.props.edges?.map(({ targetHandle }) => targetHandle)).toEqual([
    "script",
    "flexible",
    "photo",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "启动" }));
  await waitFor(() =>
    expect(runWithInputs).toHaveBeenCalledWith({
      script: "Use blue",
      flexible: "Ocean at dusk",
      photo: "asset-1",
    }),
  );
});
