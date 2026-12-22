import "@testing-library/jest-dom/vitest";
import {
  type AddWebImageToCanvas,
  ChatCanvasActionsProvider,
} from "@/components/chat/chat-canvas-actions-context";
import { WebImageReferenceStrip } from "@/components/chat/web-image-reference-strip";
import { ToastProvider } from "@/components/toast";
import { WorkflowCanvasView } from "@/components/workflow/workflow-canvas";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { WorkflowCanvasContent } from "@zora/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { workflowCanvasFixture } from "./helpers/workflow-canvas-state";

const image = {
  id: "ref",
  title: "Coast",
  imageUrl: "https://gallery.example/coast.png",
  proxyToken: "fixture",
};
const output = { query: "coast", summary: "Reference", images: [image] };
vi.mock("@/components/workflow/workflow-workspace-chrome", () => ({
  WorkflowWorkspaceChrome: ({
    onAddWebImageToCanvas,
    addedWebImages,
  }: {
    onAddWebImageToCanvas: AddWebImageToCanvas;
    addedWebImages: ReadonlySet<string>;
  }) => (
    <ChatCanvasActionsProvider
      value={{
        onAddWebImageToCanvas,
        addedWebImages,
        sessionId: "session",
        toolMessageIds: new Map(),
      }}
    >
      <WebImageReferenceStrip output={output} toolCallId="call" />
    </ChatCanvasActionsProvider>
  ),
}));

let fallback: "thumbnail" | undefined;
const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const existing = {
  id: "existing",
  type: "image-input",
  position: { x: 24, y: 160 },
  width: 900,
  height: 240,
  data: { label: "Occupied" },
};
const persistedAsset = {
  url: "/api/uploads/web-asset/file",
  mimeType: "image/png",
  width: 1200,
  height: 800,
  asset: {
    id: "web-asset",
    bucket: "project-assets",
    objectPath: "refs/photo.png",
    mimeType: "image/png",
    byteSize: 200,
    projectId: "project-1",
    workspaceId: "workspace",
    createdAt: "2026-12-21T00:00:00Z",
  },
};

beforeEach(() => {
  fallback = undefined;
  vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", "http://localhost:3101");
  vi.stubGlobal("fetch", request);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
  request.mockImplementation(async (url, init) => {
    if (url.endsWith("/api/web-images/persist"))
      return Response.json({ ...persistedAsset, fallback }, { status: 201 });
    if (
      url.endsWith("/api/workflow-canvases/canvas-1") &&
      init?.method === "PUT"
    )
      return Response.json({ version: 2 });
    return Response.json({ url: "/fixture.png" });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  request.mockReset();
});

function show(nodes: WorkflowCanvasContent["nodes"]) {
  render(
    <ToastProvider>
      <WorkflowCanvasView
        canvas={workflowCanvasFixture({}, { nodes })}
        accessToken="login"
        projectName="Fixture"
        imageModels={[]}
      />
    </ToastProvider>,
  );
}

it("persists the signed reference, inserts one proportional node into unoccupied space and saves the graph", async () => {
  show([existing]);
  const add = screen.getByRole("button", { name: "加入画布" });
  fireEvent.click(add);
  fireEvent.click(add);
  await waitFor(() => expect(screen.getByText("已加入画布")).toBeVisible());
  const persist = request.mock.calls.filter(([url]) =>
    url.endsWith("/api/web-images/persist"),
  );
  expect(persist).toHaveLength(1);
  expect(persist[0]?.[1]).toMatchObject({
    method: "POST",
    headers: { Authorization: "Bearer login" },
  });
  expect(JSON.parse(String(persist[0]?.[1]?.body))).toEqual({
    proxyToken: "fixture",
    projectId: "project-1",
    canvasId: "canvas-1",
    title: "Coast",
  });
  const save = request.mock.calls.find(
    ([url, init]) =>
      url.endsWith("/api/workflow-canvases/canvas-1") && init?.method === "PUT",
  );
  const { content } = JSON.parse(String(save?.[1]?.body)) as {
    content: WorkflowCanvasContent;
  };
  expect(content.nodes).toHaveLength(2);
  const node = content.nodes.find((item) => item.data.assetId === "web-asset");
  expect(node).toMatchObject({
    type: "image-input",
    width: 400,
    height: 267,
    data: { aspectRatio: "1200:800", label: "Coast", mimeType: "image/png" },
  });
  expect(node?.position.y).toBeGreaterThanOrEqual(400);
  const located = screen.getByRole("button", {
    name: "已加入，点击定位到画布",
  });
  expect(located).toBeEnabled();
  fireEvent.click(located);
  await screen.findByText("已在画布中，已为你定位");
  expect(
    request.mock.calls.filter(([url]) =>
      url.endsWith("/api/web-images/persist"),
    ),
  ).toHaveLength(1);
  expect(
    request.mock.calls.filter(([, init]) => init?.method === "PUT"),
  ).toHaveLength(1);
});

it("shows a capacity error and leaves the remote image and canvas untouched at 500 nodes", async () => {
  show(
    Array.from({ length: 500 }, (_, index) => ({
      id: `node-${index}`,
      type: "text",
      position: { x: index * 1000, y: 0 },
      data: { label: "Text" },
    })),
  );
  fireEvent.click(screen.getByRole("button", { name: "加入画布" }));
  await waitFor(() =>
    expect(screen.getByText("画布最多容纳 500 个节点。")).toBeVisible(),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "加入画布" })).toBeEnabled(),
  );
  expect(
    request.mock.calls.filter(
      ([url, init]) =>
        url.endsWith("/api/web-images/persist") || init?.method === "PUT",
    ),
  ).toEqual([]);
});

it("reports a thumbnail fallback after saving the node", async () => {
  fallback = "thumbnail";
  show([]);
  fireEvent.click(screen.getByRole("button", { name: "加入画布" }));
  await waitFor(() =>
    expect(screen.getByText("原图源站受限，已将预览图加入画布")).toBeVisible(),
  );
});
