import {
  ImageMultiAngleDialog,
  MultiAnglePreview,
} from "@/components/workflow/nodes/image-multi-angle-dialog";
import {
  DEFAULT_MULTI_ANGLE,
  MULTI_ANGLE_PRESETS,
  buildGroundingConstraint,
  buildMultiAnglePrompt,
  horizontalAngleToLabel,
  normalizeMultiAngleState,
  summarizeMultiAngle,
  verticalAngleToLabel,
} from "@/components/workflow/utils/multi-angle-camera";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);
it("presets preserve the rear view and elevated shots keep contact with the supporting plane", () => {
  expect(MULTI_ANGLE_PRESETS).toContainEqual({
    label: "背面",
    yaw: 180,
    pitch: 0,
  });
  expect(horizontalAngleToLabel(270)).toBe("left side view");
  expect(horizontalAngleToLabel(45)).toBe("right three-quarter view");
  expect(horizontalAngleToLabel(-180)).toBe("rear view");
  expect(verticalAngleToLabel(-30)).toMatch(/low-angle/);
  expect(buildGroundingConstraint(60)).toContain("visible contact patch");
  expect(
    buildMultiAnglePrompt({
      yaw: 180,
      pitch: 45,
      distance: 2,
      extraNote: "Keep the original colors",
    }),
  ).toMatch(
    /180° \(rear view\)[\s\S]*wide shot[\s\S]*visible contact patch[\s\S]*Keep the original colors/,
  );
});

it("clamps out-of-range controls and provides keyboard camera movement", () => {
  expect(
    normalizeMultiAngleState({ yaw: -999, pitch: 999, distance: Number.NaN }),
  ).toEqual({ yaw: -180, pitch: 60, distance: 1 });
  expect(
    normalizeMultiAngleState({
      yaw: Number.POSITIVE_INFINITY,
      pitch: Number.NaN,
      distance: -999,
    }),
  ).toEqual({ yaw: 0, pitch: 0, distance: 0 });
  const onChange = vi.fn();
  const { container } = render(
    <MultiAnglePreview
      assetId="synthetic"
      state={DEFAULT_MULTI_ANGLE}
      onChange={onChange}
    />,
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "拖动 3D 机位预览" }), {
    key: "ArrowRight",
  });
  expect(onChange).toHaveBeenCalledWith({ yaw: 5, pitch: 0, distance: 1 });
  expect(
    container.querySelector<HTMLElement>("[data-camera-cube]")?.style
      .transformStyle,
  ).toBe("preserve-3d");
  expect(summarizeMultiAngle({ yaw: 180, pitch: 0, distance: 1 })).toContain(
    "背面 180°",
  );
});

const { submit, setError } = vi.hoisted(() => ({
  submit: vi.fn(),
  setError: vi.fn(),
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

it("submits the decoded preview image ratio when the node has no ratio", () => {
  render(
    <ImageMultiAngleDialog
      node={sourceNode}
      assetId="source"
      onClose={vi.fn()}
    />,
  );
  const image = screen.getByAltText("原图正面");
  Object.defineProperties(image, {
    naturalWidth: { value: 2400 },
    naturalHeight: { value: 1000 },
  });
  fireEvent.load(image);
  fireEvent.click(screen.getByRole("button", { name: "生成新角度图" }));
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ sourceRatio: "2400:1000" }),
  );
});
