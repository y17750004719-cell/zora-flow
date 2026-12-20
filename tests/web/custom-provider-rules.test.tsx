import "@testing-library/jest-dom/vitest";
import { CapabilityImageSettings } from "@/components/canvas/capability-image-settings";
import { ModelsList } from "@/components/models-list";
import {
  type ImageSettingsValue,
  calculateImageSizeForModel,
  getImageParameterChoices,
  normalizeImageOutputOptionsForModel,
  normalizeWorkflowImageSettings,
  resolveImageOptionsForModel,
} from "@/providers/image-options";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { getZhenzhenImageCapabilities } from "@zora/addon-zhenzhen/image-options";
import {
  IMAGE_ASPECT_RATIO_AUTO,
  resolveImageCapabilitiesForProtocol,
} from "@zora/shared";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);

describe("custom provider rules in settings", () => {
  const alias = {
    id: "relay/image:premium",
    model: "premium",
    capabilityModel: "gpt-image-2.6-flare",
    provider: "relay",
    displayName: "premium",
    description: "",
    protocol: "openai-image",

    imageCapabilities: resolveImageCapabilitiesForProtocol(
      "gpt-image-2.6-flare",
      "openai",
    ),
  };
  it("recovers automatic framing for a saved node before the catalogue loads", () => {
    const model = "relay/images:dall-e-3";
    expect(
      normalizeWorkflowImageSettings(
        model,
        undefined,
        {
          aspectRatio: IMAGE_ASPECT_RATIO_AUTO,
          resolution: "2k",
        },
        "text-to-image",
      ),
    ).toMatchObject({ aspectRatio: IMAGE_ASPECT_RATIO_AUTO });
    expect(
      resolveImageOptionsForModel({ model, resolution: "1k" }).resolution,
    ).toBe("1k");
  });
  it("uses reference model capabilities throughout settings without replacing the alias", () => {
    expect(getImageParameterChoices(alias.id, alias).qualities).toContain(
      "max",
    );
    expect(getImageParameterChoices(alias.id, alias).formats).toContain("svg");
    expect(
      resolveImageOptionsForModel({ model: alias.id, quality: "max" }, alias),
    ).toMatchObject({ quality: "max" });
    const value = {
      outputFormat: "webp" as const,
      outputCompression: 80,
      moderation: "low" as const,
      size: "1536x864",
    };
    expect(normalizeImageOutputOptionsForModel(alias, value)).toEqual(value);
    expect(
      normalizeImageOutputOptionsForModel(alias, {
        outputFormat: "webp" as const,
        size: "1536x864",
        moderation: "low",
        outputCompression: 80,
      }),
    ).toMatchObject({
      outputFormat: "webp",
      size: "1536x864",
      outputCompression: 80,
      moderation: "low",
    });
    expect(
      calculateImageSizeForModel({ model: alias.id, ...value }, alias),
    ).toMatchObject({ width: 1536, height: 864 });
    expect(alias.model).toBe("premium");
  });
  it("shows model-specific Gemini and older GPT choices", () => {
    const choices = getImageParameterChoices("relay:gemini-3.1-flash-image");
    expect(choices.resolutions).toContain("0.5k");
    expect(choices.ratios["1:8"]).toBe("1:8");
    expect(choices.qualities).toEqual([]);
    expect(getImageParameterChoices("relay:gpt-image-1.5").resolutions).toEqual(
      ["1k", "auto"],
    );
    expect(getImageParameterChoices("relay:gpt-image-1.5").ratios).toEqual({
      square: "1:1",
      portrait: "2:3",
      landscape: "3:2",
    });
  });
  it("does not leak fallback qualities into a recognized model without declared capabilities", () => {
    const seedream = {
      id: "seedream-v5.5",
      model: "seedream-v5.5",
      displayName: "Seedream 5.5",
      description: "",
      provider: "relay",
    };
    expect(getImageParameterChoices(seedream.id, seedream).qualities).toEqual(
      [],
    );
  });
  it("keeps Seedream choices and output state limited to its declared contract", () => {
    const model = {
      id: "seedream-v5.5",
      model: "seedream-v5.5",
      displayName: "Seedream 5.5",
      description: "",
      provider: "relay",
      protocol: "openai-image",

      imageCapabilities: resolveImageCapabilitiesForProtocol(
        "seedream-v5.5",
        "openai",
      ),
    } as const;
    expect(getImageParameterChoices(model.id, model)).toMatchObject({
      formats: ["png", "jpg"],
      resolutions: ["1k", "1.5k", "2k", "auto"],
      qualities: [],
    });
    expect(
      normalizeImageOutputOptionsForModel(model, {
        quality: "high",
        outputFormat: "webp",
        outputCompression: 80,
        moderation: "low",
        background: "transparent",
      }),
    ).toEqual({ background: "transparent", outputFormat: "png" });
    expect(
      normalizeImageOutputOptionsForModel(model, { size: "2880x2880" }),
    ).not.toHaveProperty("size");
    const onChange = vi.fn();
    render(
      <CapabilityImageSettings
        model={model}
        value={{ outputFormat: "jpg" }}
        surface="canvas"
        onChange={onChange}
      />,
    );
    expect(screen.getByLabelText("请求尺寸")).toBeInTheDocument();
    expect(screen.getByText("背景")).toBeInTheDocument();
    expect(screen.queryByLabelText("内容审核")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("输出压缩")).not.toBeInTheDocument();
  });

  it("keeps native Gemini Nano capabilities separate from OpenAI quality fields", () => {
    const model = {
      id: "relay/image-gemini:nano-banana-2.1",
      model: "nano-banana-2.1",
      displayName: "Nano Banana 2.1",
      description: "",
      provider: "relay/image-gemini",
      protocol: "gemini",
      imageCapabilities: {
        outputFormats: ["png"],
        qualities: [],
        resolutions: ["1k", "2k", "4k", "auto"],
        defaultResolution: "1k",
        requestFields: ["aspectRatio", "imageSize"],
        inputModes: ["text-to-image", "image-to-image"],
        maxInputImages: 14,
        maxOutputs: 1,
      },
    } as const;
    const choices = getImageParameterChoices(model.id, model);
    expect(choices.resolutions).toEqual(["1k", "2k", "4k", "auto"]);
    expect(choices.ratios.wide).toBe("16:9");
    expect(choices.qualities).toEqual([]);
  });
  it("uses OpenAI protocol metadata for Nano fields even when its model is Gemini-branded", () => {
    const model = {
      id: "relay/image:gemini-3-pro-image-preview",
      model: "gemini-3-pro-image-preview",
      displayName: "Nano Banana Pro",
      description: "",
      provider: "relay",
      protocol: "openai-image",
      imageCapabilities: {
        outputFormats: [],
        qualities: ["auto", "low", "medium", "high"],
        resolutions: ["auto"],
        requestFields: ["aspect_ratio", "quality"],
        inputModes: ["text-to-image", "image-to-image"],
        maxOutputs: 1,
      },
    } as const;
    expect(getImageParameterChoices(model.id, model).ratios.wide).toBe("16:9");
    expect(getImageParameterChoices(model.id, model).qualities).toEqual([
      "auto",
      "low",
      "medium",
      "high",
    ]);
    expect(
      normalizeImageOutputOptionsForModel(model, { quality: "max" }),
    ).toEqual({ quality: "high" });
    expect(
      resolveImageOptionsForModel(
        {
          model: model.id,
          aspectRatio: "16:9",
          resolution: "auto",
          quality: "high",
        },
        model,
      ),
    ).toMatchObject({
      aspectRatio: "16:9",
      resolution: "auto",
      quality: "high",
    });
  });
  it("gates ZHENZHEN SVG choices to text-to-image mode", () => {
    const model = {
      id: "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-flare",
      model: "ZHENZHEN/z-image:zhenzhen-image-g-v2.6-flare",
      displayName: "G v2.6 Flare",
      description: "",
      provider: "zhenzhen",
      protocol: "openai-image",
    };
    expect(
      getImageParameterChoices(model.id, model, "text-to-image").formats,
    ).toContain("svg");
    expect(
      getImageParameterChoices(model.id, model, "image-to-image").formats,
    ).not.toContain("svg");
  });
  it("offers explicit OpenAI sizes and moderation in the existing form", () => {
    const onChange = vi.fn();
    render(
      <CapabilityImageSettings model={alias} value={{}} onChange={onChange} />,
    );
    fireEvent.change(screen.getByLabelText("请求尺寸"), {
      target: { value: "1536x864" },
    });
    expect(onChange).toHaveBeenLastCalledWith({ size: "1536x864" });
    fireEvent.click(
      within(screen.getByRole("group", { name: "内容审核" })).getByRole(
        "button",
        { name: "较宽松" },
      ),
    );
    expect(onChange).toHaveBeenLastCalledWith({ moderation: "low" });
    expect(screen.queryByLabelText("参考图保真度")).not.toBeInTheDocument();
  });
  it("clears an invalid pixel-size draft on blur and applies output compression", () => {
    const onChange = vi.fn();
    render(
      <CapabilityImageSettings
        model={alias}
        value={{ size: "1536x864", outputFormat: "webp" }}
        onChange={onChange}
      />,
    );
    const size = screen.getByLabelText("请求尺寸");
    fireEvent.change(size, { target: { value: "1536x" } });
    expect(size).toHaveValue("1536x");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(size);
    expect(size).toHaveValue("1536x864");
    fireEvent.change(screen.getByRole("slider", { name: "输出压缩" }), {
      target: { value: "70" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      size: "1536x864",
      outputFormat: "webp",
      outputCompression: 70,
    });
  });

  it("keeps SVG model and reasoning settings in the shared output options", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <CapabilityImageSettings
        model={alias}
        value={{ outputFormat: "svg" }}
        onChange={onChange}
      />,
    );
    const input = screen.getByLabelText("SVG 模型");
    fireEvent.change(input, {
      target: { value: "  gpt-5.4-mini " },
    });
    expect(input).toHaveValue("  gpt-5.4-mini ");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith({
      outputFormat: "svg",
      svg: { model: "gpt-5.4-mini" },
    });
    rerender(
      <CapabilityImageSettings
        model={alias}
        value={{ outputFormat: "svg", svg: { model: "gpt-5.4-mini" } }}
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByLabelText("SVG 推理强度"), {
      target: { value: "high" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      outputFormat: "svg",
      svg: { model: "gpt-5.4-mini", reasoning: { effort: "high" } },
    });
  });
  it("applies complexity to still images and frame count to GIF", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <CapabilityImageSettings
        model={alias}
        value={{ outputFormat: "png" }}
        onChange={onChange}
      />,
    );
    fireEvent.click(
      within(screen.getByRole("group", { name: "复杂度" })).getByRole(
        "button",
        { name: "中" },
      ),
    );
    expect(onChange).toHaveBeenLastCalledWith({
      outputFormat: "png",
      complexity: "medium",
    });
    rerender(
      <CapabilityImageSettings
        model={alias}
        value={{ outputFormat: "gif" }}
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByRole("slider", { name: "GIF 帧数" }), {
      target: { value: "6" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      outputFormat: "gif",
      frameCount: 6,
    });
  });

  it("allows replacing the GIF duration without restoring the previous value mid-edit", () => {
    const onChange = vi.fn();
    render(
      <CapabilityImageSettings
        model={alias}
        value={{ outputFormat: "gif", frameDurationMs: 200 }}
        onChange={onChange}
      />,
    );
    const input = screen.getByRole("spinbutton", { name: "GIF 每帧时长" });
    fireEvent.change(input, { target: { value: "" } });
    expect(input).toHaveValue(null);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "400" } });
    expect(input).toHaveValue(400);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith({
      outputFormat: "gif",
      frameDurationMs: 400,
    });
  });
  it("shows the manually selected category in the configured model list", () => {
    render(
      <ModelsList
        models={["premium"]}
        modelRules={{ premium: { category: "image" } }}
      />,
    );
    expect(screen.getByRole("list", { name: "图像模型" })).toHaveTextContent(
      "premium",
    );
    expect(
      screen.queryByRole("list", { name: "对话模型" }),
    ).not.toBeInTheDocument();
  });
});

it.each(["openai", "zhenzhen"] as const)(
  "edits canonical %s size and clears it",
  (provider) => {
    const native =
      provider === "openai" ? "gpt-image-1.5" : "zhenzhen-image-g-v2.6-flare";
    const model = {
      id: provider === "openai" ? native : `ZHENZHEN/z-image:${native}`,
      model: native,
      provider,
      displayName: native,
      description: "",
      protocol: "openai-image" as const,
      imageCapabilities:
        provider === "openai"
          ? resolveImageCapabilitiesForProtocol(native, "openai")
          : getZhenzhenImageCapabilities(native).imageCapabilities,
    };
    const update = vi.fn();
    function Harness() {
      const [value, setValue] = useState<ImageSettingsValue>({
        size: "1024x1024",
        ...(provider === "openai" ? { inputFidelity: "high" } : {}),
      });
      const normalized = normalizeImageOutputOptionsForModel(
        model,
        value,
        "image-to-image",
      );
      return (
        <CapabilityImageSettings
          model={model}
          value={normalized}
          {...(provider === "openai"
            ? { mode: "image-to-image" as const }
            : {})}
          onChange={(next) => {
            update(next);
            setValue(next);
          }}
        />
      );
    }
    render(<Harness />);
    const size = screen.getByLabelText("请求尺寸");
    expect(size).toHaveValue("1024x1024");
    fireEvent.change(size, { target: { value: "" } });
    expect(update.mock.lastCall?.[0]).not.toHaveProperty("providerOptions");
    expect(update.mock.lastCall?.[0].size).toBeUndefined();
    fireEvent.change(size, { target: { value: "auto" } });
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({ resolution: "auto" }),
    );
    fireEvent.change(size, { target: { value: "3:2" } });
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({ aspectRatio: "3:2" }),
    );
    fireEvent.change(size, { target: { value: "1536x1024" } });
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({ size: "1536x1024" }),
    );
    if (provider === "openai") {
      const fidelity = within(
        screen.getByRole("group", { name: "参考图保真度" }),
      );
      expect(fidelity.getByRole("button", { name: "高" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      fireEvent.click(fidelity.getByRole("button", { name: "默认" }));
      expect(update.mock.lastCall?.[0].inputFidelity).toBeUndefined();
    }
  },
);

it("renders Replicate advanced image options from the catalog alone", () => {
  const native = "openai/gpt-image-1.5";
  const model = {
    id: native,
    provider: "replicate",
    displayName: native,
    description: "",
    imageCapabilities: {
      outputFormats: ["png", "jpg", "webp"],
      qualities: ["low", "medium", "high"],
      resolutions: [],
      inputModes: ["text-to-image", "image-to-image"],
      maxOutputs: 1,
      backgrounds: ["auto", "opaque", "transparent"],
      supportsOutputCompression: true,
      moderationLevels: ["auto", "low"],
      inputFidelities: ["low", "high"],
    },
  } satisfies import("@/lib/server-api").ImageModelInfo;
  const onChange = vi.fn();
  render(
    <CapabilityImageSettings
      mode="image-to-image"
      model={model}
      value={{ outputFormat: "jpg", outputCompression: 80 }}
      onChange={onChange}
    />,
  );
  expect(screen.getByLabelText("输出压缩")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "内容审核" })).toBeInTheDocument();
  expect(
    screen.getByRole("group", { name: "参考图保真度" }),
  ).toBeInTheDocument();
  fireEvent.click(
    within(screen.getByRole("group", { name: "背景" })).getByRole("button", {
      name: "透明",
    }),
  );
  expect(onChange).toHaveBeenLastCalledWith({
    outputFormat: "png",
    background: "transparent",
  });
});

it.each(["openai", "zhenzhen"] as const)(
  "uses the %s 2.6 contract for GIF, SVG, and model or mode switches",
  (provider) => {
    const native =
      provider === "openai"
        ? "gpt-image-2.6-flare"
        : "zhenzhen-image-g-v2.6-flare";
    const imageCapabilities =
      provider === "openai"
        ? resolveImageCapabilitiesForProtocol(native, "openai")
        : getZhenzhenImageCapabilities(native).imageCapabilities;
    const model = {
      id: native,
      provider,
      displayName: native,
      description: "",
      imageCapabilities,
    };
    const onChange = vi.fn();
    const { rerender } = render(
      <CapabilityImageSettings
        model={model}
        value={{ outputFormat: "gif" }}
        onChange={onChange}
      />,
    );
    expect(screen.getByLabelText("GIF 帧数")).toHaveAttribute(
      "max",
      String(imageCapabilities.gif?.frameCountRange[1]),
    );
    expect(screen.getByLabelText("GIF 每帧时长")).toHaveAttribute(
      "step",
      String(imageCapabilities.gif?.frameDurationStepMs ?? 1),
    );
    expect(
      screen.queryByRole("group", { name: "背景" }),
    ).not.toBeInTheDocument();
    if (provider === "zhenzhen")
      expect(
        screen.queryByRole("group", { name: "复杂度" }),
      ).not.toBeInTheDocument();
    else
      expect(screen.getByRole("group", { name: "复杂度" })).toBeInTheDocument();
    const svg = normalizeWorkflowImageSettings(
      model.id,
      model,
      { outputFormat: "svg" },
      "text-to-image",
    );
    rerender(
      <CapabilityImageSettings model={model} value={svg} onChange={onChange} />,
    );
    expect(screen.getByLabelText("请求尺寸")).toBeInTheDocument();
    expect(screen.getByLabelText("SVG 推理强度")).toBeInTheDocument();
    if (provider === "zhenzhen") {
      expect(screen.getByText("gpt-5.4-mini")).toBeInTheDocument();
      expect(
        screen.queryByRole("textbox", { name: "SVG 模型" }),
      ).not.toBeInTheDocument();
      expect(
        normalizeWorkflowImageSettings(model.id, model, svg, "image-to-image"),
      ).toMatchObject({ outputFormat: "png" });
    } else {
      expect(
        screen.getByRole("textbox", { name: "SVG 模型" }),
      ).toBeInTheDocument();
      expect(
        normalizeWorkflowImageSettings(model.id, model, svg, "image-to-image")
          .outputFormat,
      ).toBe("svg");
    }
    const stale = {
      ...svg,
      outputFormat: "gif",
      frameCount: 9,
      frameDurationMs: 200,
      size: "1536x1024",
      background: "transparent",
      resolution: "8k",
      aspectRatio: "8:1",
      aspectRatioMode: "provider",
    } as const;
    expect(
      normalizeWorkflowImageSettings(model.id, model, stale, "image-to-image"),
    ).toMatchObject({ outputFormat: "png", background: "transparent" });
    const legacy = {
      ...model,
      id: "legacy:model",
      imageCapabilities: {
        outputFormats: ["png"],
        aspectRatios: ["1:1", "2:3"],
        resolutions: ["1k"],
        qualities: [],
        inputModes: ["text-to-image"],
        maxOutputs: 1,
      },
    } as const;
    expect(
      normalizeWorkflowImageSettings(legacy.id, legacy, stale, "text-to-image"),
    ).toEqual({ resolution: "1k", aspectRatio: "1:1", outputFormat: "png" });
  },
);
