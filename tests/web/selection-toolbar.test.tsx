import { SelectionToolbar } from "@/components/workflow/nodes/selection-toolbar";
import { defaultSelectionTools } from "@/components/workflow/utils/selection-tools";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("keeps video download and exposes three neutral frame commands", async () => {
  const onExtractFirstFrame = vi.fn();
  render(
    <SelectionToolbar
      {...position}
      {...callbacks}
      video
      preference={{ pinned: [], showNames: false }}
      onExtractFirstFrame={onExtractFirstFrame}
      onExtractLastFrame={vi.fn()}
      onOpenFramePicker={vi.fn()}
    />,
  );
  expect(screen.getByRole("link", { name: "下载视频" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "抽帧" }));
  const first = await screen.findByRole("menuitem", { name: "提取首帧" });
  expect(first.closest("[data-workflow-neutral-menu]")).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "提取尾帧" })).toBeTruthy();
  expect(
    screen.getByRole("menuitem", { name: "时间轴精准抽帧…" }),
  ).toBeTruthy();
  fireEvent.click(first);
  expect(onExtractFirstFrame).toHaveBeenCalledOnce();
});

const callbacks = {
  onAction: vi.fn(),
  onSelectOutput: vi.fn(),
  onSettings: vi.fn(),
};
const position = { x: 100, top: 100, assetId: "layers", video: false };

it("downloads SVG through the pinned link and disables raster actions", () => {
  render(
    <SelectionToolbar
      {...position}
      {...callbacks}
      mimeType="image/svg+xml"
      preference={{
        pinned: [
          "cutout",
          "erase",
          "repaint",
          "expand",
          "upscale",
          "decompose",
          "markers",
          "relight",
          "multiangle",
          "download",
        ],
        showNames: false,
      }}
    />,
  );
  expect(
    screen.getByRole("link", { name: "下载图片" }).getAttribute("download"),
  ).toBe("image.svg");
  for (const name of [
    "抠图",
    "擦除",
    "重绘",
    "扩图",
    "高清",
    "拆图层",
    "打点",
    "打光",
    "多角度",
  ]) {
    const button = screen.getByRole<HTMLButtonElement>("button", { name });
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
  }
  expect(callbacks.onAction).not.toHaveBeenCalled();
});

it.each([
  ["image/svg+xml", "image.svg", "true"],
  ["image/webp", "image.webp", null],
])(
  "uses %s for the overflow download and action state",
  async (mimeType, filename, disabled) => {
    render(
      <SelectionToolbar
        {...position}
        {...callbacks}
        mimeType={mimeType}
        preference={{ pinned: [], showNames: false }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "更多工具" }));
    const download = await screen.findByRole("menuitem", { name: "下载图片" });
    expect(download.getAttribute("download")).toBe(filename);
    expect(
      screen
        .getByRole("menuitem", { name: "高清" })
        .getAttribute("aria-disabled"),
    ).toBe(disabled);
  },
);

it("shows resolution choices in the pinned API menu and disables unsupported tiers", async () => {
  const onSelect = vi.fn();
  render(
    <SelectionToolbar
      {...position}
      {...callbacks}
      preference={{ pinned: ["upscale"], showNames: false }}
      upscaleApiMenu={{
        support: { supports2k: true, supports4k: false, supports8k: false },
        onSelect,
        onOpenSettings: vi.fn(),
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "高清" }));
  const twoK = await screen.findByRole("menuitem", { name: "2K" });
  const fourK = screen.getByRole("menuitem", { name: "4K，当前模型不支持" });
  expect(twoK.getAttribute("aria-disabled")).not.toBe("true");
  expect(fourK.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(twoK);
  expect(onSelect).toHaveBeenCalledWith("2k", expect.any(HTMLElement));
});

it("server-renders the API resolution submenu without browser globals", () => {
  expect(() =>
    renderToString(
      <SelectionToolbar
        {...position}
        {...callbacks}
        preference={{ pinned: [], showNames: false }}
        upscaleApiMenu={{
          support: { supports2k: true, supports4k: true, supports8k: true },
          onSelect: vi.fn(),
          onOpenSettings: vi.fn(),
        }}
      />,
    ),
  ).not.toThrow();
});

it("pins nine default image tools and invokes independent neutral overflow commands", async () => {
  const onMarkers = vi.fn();
  const onRelight = vi.fn();
  const onMultiAngle = vi.fn();
  render(
    <SelectionToolbar
      {...position}
      {...callbacks}
      preference={defaultSelectionTools}
      onMarkers={onMarkers}
      onRelight={onRelight}
      onMultiAngle={onMultiAngle}
    />,
  );
  const toolbar = screen.getByRole("toolbar", { name: "图片工具" });
  expect(toolbar.hasAttribute("data-workflow-neutral-menu")).toBe(true);
  expect(defaultSelectionTools.pinned).toHaveLength(9);
  fireEvent.click(screen.getByRole("button", { name: "打点" }));
  expect(onMarkers).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "打光" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "更多工具" }));
  const relight = await screen.findByRole("menuitem", { name: "打光" });
  expect(relight.closest("[data-workflow-neutral-menu]")).toBeTruthy();
  fireEvent.click(relight);
  expect(onRelight).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "更多工具" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "多角度" }));
  expect(onMultiAngle).toHaveBeenCalledOnce();
});
