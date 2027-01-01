import { useImageMarkers } from "@/components/workflow/hooks/use-image-markers";
import { ImageMarkerEditor } from "@/components/workflow/nodes/image-marker-editor";
import type { WorkflowNode } from "@/components/workflow/types";
import {
  buildMarkerEditPrompt,
  renderAnnotatedMarkerImage,
} from "@/components/workflow/utils/image-markers";
import {
  loadSameOriginImageBitmap,
  loadSameOriginImageElement,
  loadSameOriginImageObjectUrl,
} from "@/components/workflow/utils/same-origin-image";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import type { ImageMarker } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

vi.mock(
  "@/components/workflow/utils/same-origin-image",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/workflow/utils/same-origin-image")
      >();
    return {
      ...actual,
      loadSameOriginImageBitmap: vi.fn(),
      loadSameOriginImageElement: vi.fn(),
    };
  },
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("adds, moves, edits, hides and removes normalized points through node data", () => {
  const node: WorkflowNode = {
    id: "input",
    type: "image-input",
    position: { x: 0, y: 0 },
    data: { label: "图片" },
  };
  const commit = vi.fn();
  const hook = renderHook(
    ({ node }) =>
      useImageMarkers(
        node,
        (_, patch) => {
          node.data = { ...node.data, ...patch };
        },
        commit,
      ),
    { initialProps: { node } },
  );
  let id = "";
  act(() => {
    id = hook.result.current.add(0.25, 0.75);
  });
  hook.rerender({ node });
  act(() => {
    hook.result.current.move(id, -0.2, 1.2);
    hook.result.current.instruct(id, "提亮这里");
    hook.result.current.toggle();
  });
  hook.rerender({ node });
  expect(node.data).toMatchObject({
    markers: [{ id, x: 0, y: 1, instruction: "提亮这里" }],
    markersVisible: false,
  });
  expect(commit).toHaveBeenCalledTimes(8);
  act(() => hook.result.current.remove(id));
  expect(node.data.markers).toEqual([]);
});

const points: ImageMarker[] = [
  { id: "one", x: 0.25, y: 0.75, instruction: "提亮这里" },
];

it("uses distinct single and dual instructions and retains marker numbers across skipped points", () => {
  expect(buildMarkerEditPrompt(points, { mode: "dual" })).toContain(
    "Image 1 is the clean original",
  );
  expect(
    buildMarkerEditPrompt(
      [{ ...points[0], id: "empty", x: 0, y: 0, instruction: " " }, ...points],
      { mode: "single" },
    ),
  ).toMatch(/erase all numbered circles[\s\S]*#2 \(x: 25\.00%, y: 75\.00%\)/);
  expect(() => buildMarkerEditPrompt([], { mode: "dual" })).toThrow(
    "填写修改指令",
  );
});

it("rejects a 21st marker and reports image fetch failure", async () => {
  const node: WorkflowNode = {
    id: "input",
    type: "image-input",
    position: { x: 0, y: 0 },
    data: {
      label: "图片",
      markers: Array.from({ length: 20 }, (_, index) => ({
        id: String(index),
        x: 0,
        y: 0,
        instruction: "",
      })),
    },
  };
  const { result } = renderHook(() => useImageMarkers(node, vi.fn()));
  expect(() => result.current.add(0, 0)).toThrow("最多添加 20 个");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
  );
  await expect(
    loadSameOriginImageObjectUrl(
      "missing",
      "local",
      new AbortController().signal,
    ),
  ).rejects.toThrow("无法读取原图");
});

it("draws circles, retries JPEG and releases the bitmap and canvas on success and encode errors", async () => {
  const ctx = {
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  );
  const close = vi.fn();
  vi.mocked(loadSameOriginImageBitmap).mockResolvedValue({
    width: 80,
    height: 60,
    close,
  } as unknown as ImageBitmap);
  let canvas: HTMLCanvasElement | undefined;
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementation(function (this: HTMLCanvasElement, done, type) {
      canvas = this;
      done(
        new Blob([type === "image/png" ? "x".repeat(50) : "x"], {
          type: type ?? "image/png",
        }),
      );
    });
  const request = {
    assetId: "image",
    accessToken: "local",
    markers: points,
    signal: new AbortController().signal,
    budget: 40,
  };
  await expect(renderAnnotatedMarkerImage(request)).resolves.toMatch(
    /^data:image\/jpeg/,
  );
  expect(ctx.fillText).toHaveBeenCalledWith(
    "1",
    expect.any(Number),
    expect.any(Number),
  );
  expect(canvas?.width).toBe(1);
  encode.mockImplementation((done) => done(null));
  await expect(renderAnnotatedMarkerImage(request)).rejects.toThrow("无法编码");
  expect(close).toHaveBeenCalledTimes(2);
  expect(canvas?.height).toBe(1);
});

const { submit, setError, updateNodeData } = vi.hoisted(() => ({
  submit: vi.fn(),
  setError: vi.fn(),
  updateNodeData: vi.fn(),
}));
vi.mock("@/components/workflow/workflow-context", () => ({
  useWorkflowCanvas: () => ({ accessToken: "fixture", updateNodeData }),
}));
vi.mock(
  "@/components/workflow/hooks/use-visual-image-edit",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/workflow/hooks/use-visual-image-edit")
    >()),
    useVisualImageModel: () => ({
      models: [],
      model: { id: "fixture" },
      selectModel: vi.fn(),
    }),
    useVisualImageSubmission: () => ({
      submit,
      busy: false,
      error: "",
      setError,
    }),
  }),
);
const sourceNode = {
  id: "preview",
  type: "image-preview",
  position: { x: 0, y: 0 },
  data: { label: "图片" },
};

it.each(["Backspace", "Delete"])(
  "flushes a focused draft and handles %s on the marker locally",
  async (key) => {
    vi.mocked(loadSameOriginImageElement).mockResolvedValue({
      naturalWidth: 4032,
      naturalHeight: 3024,
    } as HTMLImageElement);
    const node = {
      ...sourceNode,
      data: {
        ...sourceNode.data,
        markers: [{ id: "point", x: 0.5, y: 0.5, instruction: "" }],
      },
    };
    updateNodeData.mockClear();
    submit.mockClear();
    render(
      <ImageMarkerEditor
        node={node}
        assetId="source"
        onClose={vi.fn()}
        frame={{ left: 0, top: 0, width: 200, height: 200 }}
      />,
    );
    const marker = await screen.findByRole("button", { name: "标记点 1" });
    expect(marker.closest(".nokey")).toBeTruthy();
    fireEvent.click(marker);
    const input = screen.getByRole("textbox", { name: "标记点修改指令" });
    input.focus();
    fireEvent.change(input, { target: { value: "立即提交的草稿" } });
    expect(updateNodeData).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "按点生成修改图" }));
    expect(document.activeElement).toBe(input);
    expect(updateNodeData).toHaveBeenCalledWith(node.id, {
      markers: [{ ...node.data.markers[0], instruction: "立即提交的草稿" }],
    });
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining("立即提交的草稿"),
      }),
    );
    marker.focus();
    const event = createEvent.keyDown(marker, { key, cancelable: true });
    fireEvent(marker, event);
    expect(event.defaultPrevented).toBe(true);
    expect(updateNodeData).toHaveBeenLastCalledWith(node.id, { markers: [] });
  },
);
