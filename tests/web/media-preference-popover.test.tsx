// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { CapabilityImageSettings } from "@/components/canvas/capability-image-settings";
import { ImageModelPreferencePopover } from "@/components/image-model-preference";
import { useImageModelPreference } from "@/hooks/use-image-model-preference";
import { buildRunStreamRequest } from "@/lib/chat-send-helpers";
import { notifyModelDirectoryChanged } from "@/lib/model-directory-sync";
import type { ImageModelInfo } from "@/lib/server-api";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getZhenzhenVideoModel } from "@zora/addon-zhenzhen/server/video-models";
import { ZhenzhenVideoSettings } from "@zora/addon-zhenzhen/web/video-settings";
import { resolveImageCapabilitiesForProtocol } from "@zora/shared";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const catalogs = vi.hoisted(() => ({
  fetchImageModels: vi.fn(),
  fetchVideoModels: vi.fn(),
  fetchModels: vi.fn(async () => ({ models: [] })),
}));
vi.mock("@/lib/server-api", () => catalogs);
const imageKey = "zora:image-model-preference";
const videoKey = "zora:video-model-preference";
const imageA = {
  id: "image/a",
  provider: "image",
  displayName: "Image A",
  description: "Static image test model",
  imageCapabilities: {
    aspectRatios: ["1:1", "16:9"],
    resolutions: ["1k", "2k"],
    qualities: ["high"],
    outputFormats: ["png"],
    inputModes: ["text-to-image"],
    maxOutputs: 1,
  },
} satisfies ImageModelInfo;
const imageB = {
  ...imageA,
  id: "image/b",
  displayName: "Image B",
  imageCapabilities: {
    ...imageA.imageCapabilities,
    resolutions: ["1k"],
    qualities: [],
  },
};
const videoA = {
  id: "video/a",
  displayName: "Video A",
  provider: "video",
  capabilities: { audio: true },
  limits: {
    maxDuration: 8,
    allowedDurations: [4, 8],
    defaultDuration: 4,
    allowedResolutions: ["720p", "1080p"],
    allowedAspectRatios: ["16:9", "9:16"],
  },
};
const addonProfile = getZhenzhenVideoModel("seedance-2.0-standard-multi");
const addon = {
  ...addonProfile,
  id: "ZHENZHEN/z-video:seedance-2.0-standard-multi",
  displayName: "Addon Video",
  provider: "zhenzhen",
};
const upscaler = {
  ...getZhenzhenVideoModel("zhenzhen-upscaler"),
  id: "ZHENZHEN/z-video:zhenzhen-upscaler",
  displayName: "Upscaler",
  provider: "zhenzhen",
};

function Fixture({
  nativeAvailable = false,
  nativeEngine = "codex",
}: { nativeAvailable?: boolean; nativeEngine?: "codex" | "antigravity-acp" }) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" ref={anchorRef} onClick={() => setOpen(!open)}>
        设置偏好
      </button>
      <ImageModelPreferencePopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        nativeAvailable={nativeAvailable}
        nativeEngine={nativeEngine}
      />
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  catalogs.fetchImageModels
    .mockReset()
    .mockResolvedValue({ models: [imageA, imageB] });
  catalogs.fetchVideoModels
    .mockReset()
    .mockResolvedValue({ models: [videoA, addon, upscaler] });
});
afterEach(cleanup);

async function selectModel(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(screen.getByRole("button", { name: "模型" }));
  await user.click(await screen.findByRole("button", { name }));
}

describe("media preference popover", () => {
  it("switches an empty Codex image catalog from auto to native without affecting fallback or video", async () => {
    const user = userEvent.setup();
    catalogs.fetchImageModels.mockResolvedValue({ models: [] });
    catalogs.fetchVideoModels.mockResolvedValue({ models: [] });
    const view = render(<Fixture nativeAvailable />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    await waitFor(() => expect(catalogs.fetchImageModels).toHaveBeenCalled());
    const toggle = screen.getByRole("switch", { name: "自动" });
    expect(toggle).toBeEnabled();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(JSON.parse(localStorage.getItem(imageKey) ?? "{}").mode).toBe(
      "agent-native",
    );
    expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
      "Codex 原生生图",
    );
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    view.rerender(<Fixture nativeAvailable={false} />);
    expect(toggle).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "视频偏好" }));
    expect(screen.getByRole("switch", { name: "自动" })).toBeDisabled();
  });
  it("offers Antigravity native images in an empty catalog and restores after fallback", async () => {
    const user = userEvent.setup();
    catalogs.fetchImageModels.mockResolvedValue({ models: [] });
    const view = render(
      <Fixture nativeAvailable nativeEngine="antigravity-acp" />,
    );
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    await waitFor(() => expect(catalogs.fetchImageModels).toHaveBeenCalled());
    await user.click(screen.getByRole("switch", { name: "自动" }));
    expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
      "Antigravity 原生生图",
    );
    view.rerender(<Fixture nativeAvailable={false} />);
    expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
      "自动",
    );
    expect(screen.getByRole("switch", { name: "自动" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    view.rerender(<Fixture nativeAvailable nativeEngine="antigravity-acp" />);
    expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
      "Antigravity 原生生图",
    );
  });
  it("preserves native preference across engine fallback and restores it", async () => {
    const user = userEvent.setup();
    const view = render(<Fixture nativeAvailable />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    await selectModel(user, "Codex 原生生图");
    expect(JSON.parse(localStorage.getItem(imageKey) ?? "{}").mode).toBe(
      "agent-native",
    );
    view.rerender(<Fixture nativeAvailable={false} />);
    expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
      "Image A",
    );
    await user.click(screen.getByRole("button", { name: "模型" }));
    expect(
      screen.queryByRole("button", { name: "Codex 原生生图" }),
    ).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    view.rerender(<Fixture nativeAvailable />);
    expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
      "Codex 原生生图",
    );
    expect(JSON.parse(localStorage.getItem(imageKey) ?? "{}").mode).toBe(
      "agent-native",
    );
  });
  it("resolves unsupported native preferences to the first project model or automatic", async () => {
    localStorage.setItem(
      imageKey,
      JSON.stringify({ mode: "agent-native", models: [] }),
    );
    const { result, rerender } = renderHook(
      ({ supported }) => useImageModelPreference(false, true, supported),
      { initialProps: { supported: false } },
    );
    await waitFor(() =>
      expect(result.current.activeImageGenerationPreference).toEqual({
        mode: "manual",
        models: [imageA.id],
      }),
    );
    expect(result.current.selectedModel?.displayName).toBe("Image A");
    expect(
      buildRunStreamRequest({
        currentSessionId: "s",
        canvasId: "c",
        promptText: "cat",
        accessToken: "token",
        currentAttachments: [],
        currentMentions: [],
        currentImageGenerationPreference:
          result.current.activeImageGenerationPreference,
        requestedModel: undefined,
        effort: "default",
        runner: { engine: "builtin", model: undefined, effort: "default" },
      }).imageGenerationPreference,
    ).toEqual({ mode: "manual", models: [imageA.id] });
    expect(
      result.current.validatePreference({ mode: "agent-native", models: [] }),
    ).toEqual({ mode: "manual", models: [imageA.id] });
    rerender({ supported: true });
    expect(result.current.activeImageGenerationPreference?.mode).toBe(
      "agent-native",
    );
    catalogs.fetchImageModels.mockResolvedValue({ models: [] });
    act(notifyModelDirectoryChanged);
    await waitFor(() => expect(result.current.models).toEqual([]));
    rerender({ supported: false });
    expect(result.current.preference.mode).toBe("auto");
    expect(result.current.activeImageGenerationPreference).toBeUndefined();
  });
  it("reloads the image preferences directory while open", async () => {
    const { result, rerender } = renderHook(
      ({ open }) => useImageModelPreference(open),
      {
        initialProps: { open: false },
      },
    );
    act(notifyModelDirectoryChanged);
    expect(catalogs.fetchImageModels).not.toHaveBeenCalled();
    rerender({ open: true });
    await waitFor(() =>
      expect(result.current.models).toEqual([imageA, imageB]),
    );
    catalogs.fetchImageModels.mockResolvedValue({ models: [imageB] });
    act(notifyModelDirectoryChanged);
    await waitFor(() => expect(result.current.models).toEqual([imageB]));
  });

  it("persists auto resolution when 2.6 preferences switch from PNG to GIF", async () => {
    const user = userEvent.setup();
    const native = "gpt-image-2.6-flare";
    const model = {
      ...imageA,
      id: `relay:${native}`,
      model: native,
      imageCapabilities: resolveImageCapabilitiesForProtocol(native, "openai"),
    };
    catalogs.fetchImageModels.mockResolvedValue({ models: [model] });
    localStorage.setItem(
      imageKey,
      JSON.stringify({
        mode: "manual",
        models: [model.id],
        params: { resolution: "2k", outputFormat: "png" },
      }),
    );
    render(<Fixture />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    expect(
      await screen.findByRole("button", { name: "清晰度 2K" }),
    ).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "GIF" }));
    expect(screen.getByRole("button", { name: "清晰度 自动" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      JSON.parse(localStorage.getItem(imageKey) ?? "{}").params,
    ).toMatchObject({ outputFormat: "gif", resolution: "auto" });
  });

  it("opens the model search within settings and Escape returns to its trigger", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      imageKey,
      JSON.stringify({ mode: "manual", models: [imageA.id] }),
    );
    render(<Fixture />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    const settings = screen.getByRole("dialog", { name: "设置偏好" });
    const trigger = within(settings).getByRole("button", { name: "模型" });
    await user.click(trigger);
    const search = await within(settings).findByRole("searchbox", {
      name: "搜索模型",
    });
    await user.type(search, "Image B");
    expect(
      within(settings).getByRole("button", { name: "Image B" }),
    ).toBeInTheDocument();
    expect(
      within(settings).queryByRole("button", { name: "Image A" }),
    ).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(settings).toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
    await user.keyboard("{Escape}");
    expect(settings).not.toBeInTheDocument();
  });

  it("clears transparent background when a saved image preference switches to JPEG", async () => {
    const user = userEvent.setup();
    const seedream = {
      ...imageA,
      id: "seedream-v5.5",
      displayName: "Seedream 5.5",
      imageCapabilities: {
        ...imageA.imageCapabilities,
        outputFormats: ["png", "jpg"],
        backgrounds: ["auto", "opaque", "transparent"],
        qualities: [],
        maxInputImages: 10,
      },
    } satisfies ImageModelInfo;
    catalogs.fetchImageModels.mockResolvedValue({ models: [seedream] });
    localStorage.setItem(
      imageKey,
      JSON.stringify({
        mode: "manual",
        models: [seedream.id],
        params: { outputFormat: "png", background: "transparent" },
      }),
    );
    render(<Fixture />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    await user.click(await screen.findByRole("button", { name: "JPEG" }));
    expect(JSON.parse(localStorage.getItem(imageKey) ?? "{}").params).toEqual({
      outputFormat: "jpg",
    });
  });

  it("restores manual models, persists compatible choices, and preserves them through Auto", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      imageKey,
      JSON.stringify({ mode: "manual", models: [imageA.id] }),
    );
    localStorage.setItem(
      videoKey,
      JSON.stringify({ mode: "manual", models: [videoA.id, addon.id] }),
    );
    const view = render(<Fixture />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
        imageA.displayName,
      ),
    );
    const hint = /已锁定此模型.*Agent 可按需单次调整/;
    expect(screen.getByText(hint)).toHaveClass(
      "mb-3",
      "text-xs",
      "text-muted-foreground",
    );
    expect(screen.queryByLabelText("宽度")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清晰度 2K" }));
    await user.click(
      within(screen.getByRole("group", { name: "宽高比" })).getByRole(
        "button",
        { name: "16:9" },
      ),
    );
    await selectModel(user, imageB.displayName);
    expect(
      screen.queryByRole("button", { name: "清晰度 2K" }),
    ).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(imageKey) ?? "{}")).toEqual({
      mode: "manual",
      models: [imageB.id],
      params: { aspectRatio: "16:9" },
    });
    await user.click(screen.getByRole("button", { name: "视频偏好" }));
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
        videoA.displayName,
      ),
    );
    await user.click(screen.getByRole("button", { name: "模型" }));
    expect(await screen.findByRole("searchbox")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Upscaler" }),
    ).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    const duration = screen.getByRole("slider", { name: "时长" });
    expect(duration).toHaveAttribute("aria-valuenow", "4");
    fireEvent.keyDown(duration, { key: "ArrowRight" });
    expect(duration).toHaveAttribute("aria-valuenow", "8");
    await user.click(screen.getByRole("checkbox", { name: "生成音频" }));
    await user.click(screen.getByRole("switch", { name: "自动" }));
    expect(screen.getByText(/按本轮任务和素材选择模型/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "模型" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
      videoA.displayName,
    );
    expect(duration).toHaveAttribute("aria-valuenow", "8");
    expect(duration).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("checkbox", { name: "生成音频" }),
    ).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "生成音频" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "恢复该模型默认" }),
    ).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "生图偏好" }));
    expect(screen.getByText(hint)).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "自动" }));
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
    await selectModel(user, imageB.displayName);
    expect(screen.getByRole("button", { name: "模型" })).toBeEnabled();
    view.unmount();
    render(<Fixture />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    await user.click(screen.getByRole("button", { name: "视频偏好" }));
    await user.click(screen.getByRole("switch", { name: "自动" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
        videoA.displayName,
      ),
    );
    expect(screen.getByRole("slider", { name: "时长" })).toHaveAttribute(
      "aria-valuenow",
      "8",
    );
    expect(
      screen.getByRole("checkbox", { name: "生成音频" }),
    ).not.toBeChecked();
    await selectModel(user, addon.displayName);
    expect(screen.queryByText(/参考视频 URL/)).not.toBeInTheDocument();
    expect(screen.queryByText(/参考音频 URL/)).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "设置偏好" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("persists ratio Auto on reopen, preserves it through the overall mode, and hides unsupported ratios", async () => {
    const user = userEvent.setup();
    const noRatio = {
      ...imageB,
      imageCapabilities: { ...imageB.imageCapabilities, aspectRatios: [] },
    };
    catalogs.fetchImageModels.mockResolvedValue({ models: [imageA, noRatio] });
    localStorage.setItem(
      imageKey,
      JSON.stringify({ mode: "manual", models: [imageA.id] }),
    );
    const first = render(<Fixture />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    const buttons = within(
      await screen.findByRole("group", { name: "宽高比" }),
    );
    const auto = buttons.getByRole("button", { name: "自动" });
    expect(buttons.getAllByRole("button").at(-1)).toBe(auto);
    const fixed = buttons.getByRole("button", { name: "16:9" });
    await user.click(fixed);
    expect(fixed).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByLabelText("宽度")).not.toBeInTheDocument();
    expect(screen.queryByText("自定义比例")).not.toBeInTheDocument();
    await user.click(auto);
    expect(auto).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "清晰度 2K" }));
    expect(auto).toHaveAttribute("aria-pressed", "true");
    expect(
      JSON.parse(localStorage.getItem(imageKey) ?? "{}").params,
    ).toMatchObject({ aspectRatio: "auto" });
    await user.click(screen.getByRole("switch", { name: "自动" }));
    expect(
      screen.queryByRole("group", { name: "宽高比" }),
    ).not.toBeInTheDocument();
    first.unmount();
    render(<Fixture />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    await selectModel(user, imageA.displayName);
    expect(
      within(await screen.findByRole("group", { name: "宽高比" })).getByRole(
        "button",
        { name: "自动" },
      ),
    ).toHaveAttribute("aria-pressed", "true");
    await selectModel(user, noRatio.displayName);
    expect(
      screen.queryByRole("group", { name: "宽高比" }),
    ).not.toBeInTheDocument();
    expect(
      JSON.parse(localStorage.getItem(imageKey) ?? "{}").params,
    ).not.toHaveProperty("aspectRatio");
  });

  it("locks native sliders and options and blocks a custom details toggle while canvas copies stay enabled", async () => {
    const user = userEvent.setup();
    const openai = {
      ...imageA,
      id: "openai/fixture:gpt-image-2",
      protocol: "openai-image",

      imageCapabilities: {
        ...imageA.imageCapabilities,
        outputFormats: ["jpg"],
        supportsOutputCompression: true,
      },
    } satisfies ImageModelInfo;
    catalogs.fetchImageModels.mockResolvedValue({ models: [openai, imageB] });
    const imageParams = {
      outputFormat: "jpg",
      outputCompression: 43,
    };
    localStorage.setItem(
      imageKey,
      JSON.stringify({
        mode: "manual",
        models: [openai.id],
        params: imageParams,
      }),
    );
    localStorage.setItem(
      videoKey,
      JSON.stringify({
        mode: "manual",
        models: [addon.id],
        params: { resolution: "720p" },
      }),
    );
    render(<Fixture />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    const slider = await screen.findByRole("slider");
    expect(slider).toHaveValue("43");
    await user.click(screen.getByRole("switch", { name: "自动" }));
    const saved = localStorage.getItem(imageKey);
    expect(slider).not.toBeInTheDocument();
    const modelTrigger = screen.getByRole("button", { name: "模型" });
    expect(modelTrigger).toBeEnabled();
    expect(localStorage.getItem(imageKey)).toBe(saved);
    expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
      "自动",
    );

    await user.click(screen.getByRole("button", { name: "视频偏好" }));
    const summary = await screen.findByText("更多模型选项");
    const details = summary.closest("details");
    await user.click(summary);
    expect(details).toHaveAttribute("open");
    await user.click(screen.getByRole("switch"));
    expect(summary).toHaveAttribute("tabindex", "-1");
    expect(summary).toHaveAttribute("aria-disabled", "true");
    expect(fireEvent.click(summary)).toBe(false);
    for (const key of ["Enter", " "])
      expect(fireEvent.keyDown(summary, { key })).toBe(false);
    expect(details).toHaveAttribute("open");
    expect(screen.getByLabelText("ZHENZHEN 分辨率")).toBeDisabled();
    await user.click(screen.getByRole("switch"));
    expect(screen.getByLabelText("ZHENZHEN 分辨率")).toHaveValue("720p");
    await user.click(summary);
    expect(details).not.toHaveAttribute("open");
    await user.click(screen.getByRole("switch"));
    await user.keyboard("{Escape}");

    // Canvas forms are independent of both stored settings and the popover's fieldset.
    const onChange = vi.fn();
    render(
      <>
        <CapabilityImageSettings
          model={openai}
          value={{ outputFormat: "jpg", outputCompression: 43 }}
          onChange={onChange}
        />
        <ZhenzhenVideoSettings
          model={addon.id}
          value={{}}
          onChange={onChange}
        />
      </>,
    );
    expect(screen.getByRole("slider")).toBeEnabled();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "57" } });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ outputCompression: 57 }),
    );
    const canvasSummary = screen.getByText("更多模型选项");
    await user.click(canvasSummary);
    expect(canvasSummary.closest("details")).toHaveAttribute("open");
  });

  it("shows an automatic placeholder without a saved model and keeps retry and close enabled", async () => {
    const user = userEvent.setup();
    catalogs.fetchImageModels.mockRejectedValueOnce(new Error("offline"));
    render(<Fixture />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    const retry = await screen.findByRole("button", { name: "重试" });
    expect(retry).toBeEnabled();
    await user.click(retry);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "模型" })).toHaveTextContent(
        "自动",
      ),
    );
    expect(screen.getByRole("button", { name: "模型" })).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "恢复该模型默认" }),
    ).not.toBeInTheDocument();
    expect(localStorage.getItem(imageKey)).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("ignores mutations even from callbacks retained before switching to Auto", async () => {
    localStorage.setItem(
      imageKey,
      JSON.stringify({
        mode: "manual",
        models: [imageA.id],
        params: { resolution: "2k" },
      }),
    );
    const { result } = renderHook(() => useImageModelPreference(true));
    await waitFor(() =>
      expect(result.current.selectedModel?.id).toBe(imageA.id),
    );
    const { selectModel, updateParams, resetParams } = result.current;
    act(() => result.current.setMode("auto"));
    const saved = localStorage.getItem(imageKey);
    act(() => {
      selectModel(imageB.id);
      updateParams({ resolution: "1k" });
      resetParams();
      result.current.resetParams();
    });
    expect(localStorage.getItem(imageKey)).toBe(saved);
    expect(result.current.preference).toMatchObject({
      mode: "auto",
      models: [imageA.id],
      params: { resolution: "2k" },
    });
  });

  it("keeps unavailable values through offline retry and enables explicit replacement", async () => {
    const user = userEvent.setup();
    const saved = JSON.stringify({
      mode: "manual",
      models: ["unavailable"],
      params: { resolution: "2k" },
    });
    localStorage.setItem(imageKey, saved);
    catalogs.fetchImageModels.mockRejectedValueOnce(new Error("offline"));
    render(<Fixture />);
    await user.click(screen.getByRole("button", { name: "设置偏好" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("目录加载失败");
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "unavailable 已不可用",
    );
    expect(localStorage.getItem(imageKey)).toBe(saved);
    await selectModel(user, imageB.displayName);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(imageKey) ?? "{}")).toEqual({
      mode: "manual",
      models: [imageB.id],
      params: {},
    });
  });
});
