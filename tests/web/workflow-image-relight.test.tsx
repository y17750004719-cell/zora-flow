import { ImageRelightDialog } from "@/components/workflow/nodes/image-relight-dialog";
import { RelightSphere } from "@/components/workflow/nodes/relight-sphere";
import {
  RelightLiveRenderer,
  buildHeuristicGeometry,
  renderFallback2D,
  resolveRelightLightUniforms,
} from "@/components/workflow/utils/relight-live-renderer";
import {
  DEFAULT_LIGHTING_SETTINGS,
  azElToPosition,
  clampToRimLightZone,
  isValidRimLightPosition,
  kelvinToHex,
  positionToAzEl,
  projectLightPosition,
  slerpLightPosition,
  unprojectLightPointer,
} from "@/components/workflow/utils/relight-math";
import { buildRelightPrompt } from "@/components/workflow/utils/relight-prompt";
import { loadSameOriginImageBitmap } from "@/components/workflow/utils/same-origin-image";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("maps front, back and elevation to and from the SVG sphere, including antipodal animation", () => {
  for (const view of ["front", "perspective"] as const) {
    const original = azElToPosition(45, 30);
    const screen = projectLightPosition(original, view);
    const next = unprojectLightPointer(
      screen.x,
      screen.y,
      82 * 1.08,
      view,
      screen.depth < 0,
    );
    const angles = positionToAzEl(next);
    expect(angles.azimuthDeg).toBeCloseTo(45, -1);
    expect(angles.elevationDeg).toBeCloseTo(30, -1);
    expect(
      isValidRimLightPosition(
        clampToRimLightZone(azElToPosition(0, 5), view),
        view,
      ),
    ).toBe(true);
  }
  const a = azElToPosition(0, 0);
  const b = azElToPosition(180, 0);
  const middle = slerpLightPosition(a, b, 0.5);
  expect(Math.hypot(middle.x, middle.y, middle.z)).toBeCloseTo(82);
  expect(kelvinToHex(2000)).toMatch(/^#ff/);
  expect(kelvinToHex(8000)).toMatch(/ff$/);
});

it("keeps the cinematic structure constraints and sends exact key and rim settings into the prompt and preview", () => {
  const settings = {
    ...DEFAULT_LIGHTING_SETTINGS,
    main: azElToPosition(90, 35),
    rim: azElToPosition(180, 45),
    temperature: 8000,
    brightness: 100,
  };
  expect(buildRelightPrompt(settings, "Use gentle falloff")).toMatch(
    /identity[\s\S]*Use gentle falloff/,
  );
  expect(buildRelightPrompt(settings)).toMatch(
    /azimuth 90°, elevation 35°[\s\S]*8000K[\s\S]*Rim light ON/,
  );
  expect(resolveRelightLightUniforms(settings).lightDir[0]).toBeGreaterThan(
    0.8,
  );
  expect(
    resolveRelightLightUniforms({ ...settings, rimEnabled: false }).rim,
  ).toBe(0);
});

it("draws the 2D fallback when WebGL2 is unavailable and rejects an invalid geometry buffer", () => {
  const canvas = document.createElement("canvas");
  const gradient = { addColorStop: vi.fn() };
  const ctx = {
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    fillRect: vi.fn(),
  };
  vi.spyOn(canvas, "getContext").mockImplementation(((kind: string) =>
    kind === "2d" ? ctx : null) as typeof canvas.getContext);
  expect(() => new RelightLiveRenderer(canvas)).toThrow("WebGL2 unavailable");
  renderFallback2D(
    canvas,
    { width: 2, height: 3 } as ImageBitmap,
    DEFAULT_LIGHTING_SETTINGS,
  );
  expect(ctx.fillRect).toHaveBeenCalledTimes(2);
  expect(canvas.height).toBe(3);
  expect(
    buildHeuristicGeometry(new Uint8ClampedArray(24), 2, 3).packed,
  ).toHaveLength(24);
  expect(() => buildHeuristicGeometry(new Uint8ClampedArray(4), 2, 3)).toThrow(
    "像素尺寸无效",
  );
});

const { submit, setError } = vi.hoisted(() => ({
  submit: vi.fn(),
  setError: vi.fn(),
}));
vi.mock("@/components/workflow/utils/same-origin-image", () => ({
  loadSameOriginImageBitmap: vi.fn(),
}));
vi.mock("@/components/workflow/workflow-context", () => ({
  useWorkflowCanvas: () => ({ accessToken: "fixture" }),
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

it("returns a finite sphere position for invalid screen radii", () => {
  for (const radius of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(unprojectLightPointer(2, 8, radius, "front", false)).toEqual({
      x: 0,
      y: 0,
      z: 82,
    });
    expect(unprojectLightPointer(2, 8, radius, "front", true).z).toBe(-82);
  }
});

it("ignores zero-width drags and lets an ordinary drag bring the main light forward", () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true })),
  );
  const onChange = vi.fn();
  const { rerender } = render(
    <RelightSphere
      settings={DEFAULT_LIGHTING_SETTINGS}
      view="front"
      onChange={onChange}
    />,
  );
  const surface = screen.getByRole("application");
  Object.defineProperty(surface, "setPointerCapture", { value: vi.fn() });
  const rect = vi
    .spyOn(surface, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 0, 190));
  const handle = screen.getByRole("button", { name: "主光球，拖动调整光位" });
  fireEvent.pointerDown(handle, { button: 0 });
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.lostPointerCapture(surface);
  rect.mockReturnValue(new DOMRect(0, 0, 190, 190));
  fireEvent.pointerDown(handle, {
    button: 0,
    clientX: 100,
    clientY: 100,
    shiftKey: true,
  });
  const back = onChange.mock.lastCall?.[0].main;
  expect(back.z).toBeLessThan(0);
  fireEvent.lostPointerCapture(surface);
  rerender(
    <RelightSphere
      settings={{ ...DEFAULT_LIGHTING_SETTINGS, main: back }}
      view="front"
      onChange={onChange}
    />,
  );
  fireEvent.pointerDown(handle, { button: 0, clientX: 100, clientY: 100 });
  expect(onChange.mock.lastCall?.[0].main.z).toBeGreaterThan(0);
});

it("submits the original image dimensions before preview downsampling", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true })),
  );
  vi.mocked(loadSameOriginImageBitmap).mockImplementation(
    async (_, __, ___, maxEdge, onDimensions) => {
      expect(maxEdge).toBe(540);
      onDimensions?.(4033, 2711);
      return new Promise(() => {});
    },
  );
  render(
    <ImageRelightDialog node={sourceNode} assetId="source" onClose={vi.fn()} />,
  );
  await waitFor(() => expect(loadSameOriginImageBitmap).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "生成重打光图" }));
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ sourceRatio: "4033:2711" }),
  );
});
