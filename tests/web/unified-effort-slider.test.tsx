import "@testing-library/jest-dom/vitest";
import { formatEffortLabel } from "@/components/chat/effort-levels";
import { UnifiedEffortSlider } from "@/components/chat/unified-effort-slider";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ChatModelThinkingCapability, ThinkingEffort } from "@zora/shared";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

const levels = {
  supported: true,
  mode: "levels",
  efforts: ["default", "low", "medium", "high", "xhigh"],
  defaultEffort: "default",
} as const satisfies ChatModelThinkingCapability;

function Harness({
  capability,
  onChange,
}: {
  capability?: ChatModelThinkingCapability;
  onChange: (value: ThinkingEffort) => void;
}) {
  const [value, setValue] = useState<ThinkingEffort>("default");
  return (
    <UnifiedEffortSlider
      capability={capability}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("snaps clicks and commits a pointer drag only on release", () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  const change = vi.fn();
  render(<Harness capability={levels} onChange={change} />);
  const slider = screen.getByRole("slider");
  vi.spyOn(slider, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 142, 28),
  );
  fireEvent.pointerDown(slider, { clientX: 91, button: 0 });
  fireEvent.pointerUp(slider, { clientX: 91 });
  expect(slider).toHaveAttribute("aria-valuetext", "高");
  fireEvent.pointerDown(slider, { clientX: 91, button: 0 });
  fireEvent.pointerMove(slider, { clientX: 132 });
  expect(slider).toHaveAttribute("data-dragging");
  expect(change.mock.calls).toEqual([["high"]]);
  fireEvent.pointerUp(slider, { clientX: 132 });
  expect(slider).toHaveAttribute("aria-valuetext", "超高");
  expect(change.mock.calls).toEqual([["high"], ["xhigh"]]);
  expect(slider.querySelector("[data-effort-glow]")).toBeInTheDocument();
  for (const [key, label] of [
    ["Home", "低"],
    ["ArrowRight", "中"],
    ["End", "超高"],
    ["ArrowLeft", "高"],
  ]) {
    fireEvent.keyDown(slider, { key });
    expect(slider).toHaveAttribute("aria-valuetext", label);
  }
});

it("keeps the disabled track and respects reduced motion for supported models", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const change = vi.fn();
  const { rerender } = render(<Harness onChange={change} />);
  const slider = screen.getByRole("slider");
  expect(slider).toHaveAttribute("aria-disabled", "true");
  expect(slider).not.toHaveAttribute("tabindex");
  fireEvent.keyDown(slider, { key: "End" });
  expect(change).not.toHaveBeenCalled();
  rerender(<Harness capability={levels} onChange={change} />);
  fireEvent.keyDown(slider, { key: "End" });
  expect(slider).toHaveAttribute("aria-valuetext", "超高");
  expect(slider.querySelector("[data-effort-glow]")).toBeNull();
  expect(
    slider.querySelector("[data-effort-thumb]")?.parentElement,
  ).toHaveClass("motion-reduce:transition-none");
  rerender(
    <Harness
      capability={{ ...levels, mode: "toggle", efforts: ["off", "on"] }}
      onChange={change}
    />,
  );
  expect(slider).toHaveAttribute("aria-valuetext", "开");
  fireEvent.keyDown(slider, { key: "Home" });
  expect(slider).toHaveAttribute("aria-valuetext", "关");
});

it.each([
  ["low", "medium", "high", "xhigh", "max", "ultra"],
  ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"],
  [
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultra",
    "future_level_with_a_long_label",
  ],
])("shows the declared default and allows the highest of %j", (...efforts) => {
  const change = vi.fn();
  render(
    <Harness
      capability={{ ...levels, efforts, defaultEffort: "low" }}
      onChange={change}
    />,
  );
  const slider = screen.getByRole("slider");
  expect(slider).toHaveAttribute("aria-valuetext", "低");
  expect(slider.querySelectorAll("[data-effort-stop]")).toHaveLength(
    efforts.length,
  );
  expect(slider.parentElement).toHaveClass("w-full");
  expect(slider.previousElementSibling).toHaveClass("max-w-20", "truncate");
  fireEvent.keyDown(slider, { key: "End" });
  expect(change).toHaveBeenLastCalledWith(efforts.at(-1));
  expect(slider.querySelector("[data-effort-glow]")).toBeInTheDocument();
});

it("uses the known label for mixed-case effort identifiers", () => {
  expect(formatEffortLabel("Max")).toBe("极高");
});
