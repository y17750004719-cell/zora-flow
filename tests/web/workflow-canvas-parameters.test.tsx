import { localMediaUrl } from "@/lib/local-media-url";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getZhenzhenVideoModel } from "@zora/addon-zhenzhen/server/video-models";
import {
  resolveImageCapabilitiesForProtocol,
  workflowCanvasContentSchema,
} from "@zora/shared";
import { describe, expect, it, vi } from "vitest";
import { canvas, getApi, show } from "./workflow-canvas.fixtures";

const api = getApi();

describe("workflow generation parameters", () => {
  it("saves an exact size from auto framing and clears it when switching 2.6 to GIF", async () => {
    const user = userEvent.setup();
    const detail = canvas();
    const generator = detail.content.nodes[0];
    if (!generator) throw new Error("Image generator missing");
    const native = "gpt-image-2.6-flare";
    const model = {
      id: `relay:${native}`,
      model: native,
      provider: "relay",
      protocol: "openai-image",
      displayName: native,
      description: "",
      imageCapabilities: resolveImageCapabilitiesForProtocol(native, "openai"),
    };
    Object.assign(generator.data, {
      model: model.id,
      aspectRatio: "auto",
      aspectRatioMode: "provider",
      resolution: "2k",
      outputFormat: "png",
    });
    show(detail, [], { imageModels: [model] });
    const open = screen.getByRole("button", { name: "图像设置" });
    await user.click(open);
    let settings = within(screen.getByRole("dialog", { name: "图像设置" }));
    const size = settings.getByRole("textbox", { name: "请求尺寸" });
    fireEvent.change(size, { target: { value: "1536x1024" } });
    fireEvent.blur(size);
    expect(size).toHaveValue("1536x1024");
    await user.click(settings.getByRole("button", { name: "关闭图像设置" }));
    const save = screen.getByRole("button", { name: "保存画布" });
    await user.click(save);
    await waitFor(() =>
      expect(
        api.saveWorkflowCanvas.mock.lastCall?.[2].nodes[0].data,
      ).toMatchObject({ size: "1536x1024" }),
    );
    await user.click(open);
    settings = within(screen.getByRole("dialog", { name: "图像设置" }));
    await user.click(settings.getByRole("button", { name: "GIF" }));
    expect(
      settings.getByRole("button", { name: "清晰度 自动" }),
    ).toHaveAttribute("aria-pressed", "true");
    await user.click(settings.getByRole("button", { name: "关闭图像设置" }));
    await user.click(save);
    await waitFor(() => {
      const saved = api.saveWorkflowCanvas.mock.lastCall?.[2].nodes[0].data;
      expect(saved).toMatchObject({ outputFormat: "gif", resolution: "auto" });
      expect(saved?.size).toBeUndefined();
    });
  });

  it("submits Replicate advanced options from the canvas catalog without a resolution", async () => {
    const user = userEvent.setup();
    const detail = canvas();
    const native = "openai/gpt-image-1.5";
    const model = {
      id: native,
      displayName: native,
      description: "",
      provider: "replicate",
      imageCapabilities: {
        outputFormats: ["png", "jpg", "webp"] as const,
        qualities: ["low", "medium", "high"],
        resolutions: [],
        aspectRatios: ["1:1", "3:2", "2:3"],
        inputModes: ["text-to-image", "image-to-image"] as const,
        maxOutputs: 1,
        backgrounds: ["auto", "opaque", "transparent"] as const,
        supportsOutputCompression: true,
        moderationLevels: ["auto", "low"] as const,
        inputFidelities: ["low", "high"] as const,
      },
    };
    const generator = detail.content.nodes[0];
    if (!generator) throw new Error("Image generator missing");
    generator.data.model = native;
    api.createImageGenerationJob.mockRejectedValueOnce(new Error("offline"));
    show(detail, [], { imageModels: [model] });
    const trigger = screen.getByRole("button", { name: "图像设置" });
    expect(trigger.textContent).toBe("高 · 1:1");
    await user.click(trigger);
    const settings = within(screen.getByRole("dialog", { name: "图像设置" }));
    await user.click(settings.getByRole("button", { name: "JPEG" }));
    await user.click(settings.getByRole("button", { name: "不透明" }));
    await user.click(settings.getByRole("button", { name: "较宽松" }));
    fireEvent.change(settings.getByLabelText("输出压缩"), {
      target: { value: "43" },
    });
    await user.click(settings.getByRole("button", { name: "关闭图像设置" }));
    await user.click(screen.getByRole("button", { name: "生成图片" }));
    await waitFor(() =>
      expect(api.createImageGenerationJob).toHaveBeenCalledOnce(),
    );
    const payload = api.createImageGenerationJob.mock.calls[0]?.[1];
    expect(payload).toMatchObject({
      model: native,
      output_format: "jpg",
      background: "opaque",
      moderation: "low",
      output_compression: 43,
    });
    expect(payload?.resolution).toBeUndefined();
  });

  it("uses Seedream's ten-reference limit and submits no unsupported quality option", async () => {
    const user = userEvent.setup();
    const detail = canvas();
    detail.content.nodes = detail.content.nodes.slice(0, 1);
    detail.content.edges = [];
    const node = detail.content.nodes[0];
    if (!node) throw new Error("Image generator missing");
    const model = {
      id: "seedream-v5.5",
      model: "seedream-v5.5",
      displayName: "Seedream 5.5",
      description: "",
      provider: "relay",
      protocol: "openai-image",

      imageCapabilities: {
        outputFormats: ["png", "jpg"] as const,
        qualities: [],
        resolutions: ["1k", "1.5k", "2k", "auto"] as const,
        defaultResolution: "2k",
        inputModes: ["text-to-image", "image-to-image"] as const,
        maxInputImages: 10,
        maxOutputs: 1,
        backgrounds: ["auto", "opaque", "transparent"] as const,
        supportsCustomSize: true,
      },
    };
    node.data.model = model.id;
    api.createImageGenerationJob.mockRejectedValueOnce(new Error("offline"));
    const { container } = show(detail, [], { imageModels: [model] });
    const composer = container.querySelector<HTMLElement>(
      '[data-generator-composer="image"]',
    );
    if (!composer) throw new Error("Image composer missing");
    await user.click(
      within(composer).getByRole("button", { name: "图像设置" }),
    );
    const popup = screen.getByRole("dialog", { name: "图像设置" });
    expect(popup).toHaveClass("nodrag", "nopan", "nowheel", "nokey");
    const settings = within(popup);
    expect(settings.queryByText("质量")).not.toBeInTheDocument();
    expect(settings.queryByLabelText("输出压缩")).not.toBeInTheDocument();
    await user.click(settings.getByRole("button", { name: "关闭图像设置" }));

    const sources =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGM4AQAAygDJmcpdfgAAAABJRU5ErkJggg==";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        blob: async () =>
          new Blob(
            [Uint8Array.from(atob(sources), (byte) => byte.charCodeAt(0))],
            { type: "image/png" },
          ),
      })),
    );
    const upload =
      composer.querySelector<HTMLInputElement>('input[type="file"]');
    if (!upload) throw new Error("Reference image input missing");
    for (let index = 0; index < 10; index++) {
      api.uploadFile.mockResolvedValueOnce({
        asset: { id: `seedream-${index}` },
      });
      fireEvent.click(
        within(composer).getByRole("button", { name: "上传参考图" }),
      );
      fireEvent.click(screen.getByRole("menuitem", { name: "上传图片" }));
      await user.upload(
        upload,
        new File(
          [Uint8Array.from(atob(sources), (byte) => byte.charCodeAt(0))],
          `reference-${index}.png`,
          { type: "image/png" },
        ),
      );
    }
    expect(
      within(composer).getByRole("button", { name: "上传参考图" }),
    ).toBeDisabled();
    await user.click(
      within(composer).getByRole("button", { name: "生成图片" }),
    );
    await waitFor(() =>
      expect(api.createImageGenerationJob).toHaveBeenCalledOnce(),
    );
    expect(
      api.createImageGenerationJob.mock.calls[0]?.[1].input_images,
    ).toHaveLength(10);
    expect(api.createImageGenerationJob.mock.calls[0]?.[1]).not.toHaveProperty(
      "quality",
    );
  });

  it("syncs image capability controls when switching protocols", async () => {
    const user = userEvent.setup();
    const detail = canvas();
    const generator = detail.content.nodes[0];
    if (!generator) throw new Error("Expected an image generator node");
    generator.data.model = "gemini-nano";
    show(detail, [], {
      imageModels: [
        {
          id: "gemini-nano",
          model: "nano-banana-2.1",
          displayName: "Gemini Nano",
          description: "",
          provider: "relay/image-gemini",
          protocol: "gemini",
          imageCapabilities: {
            outputFormats: ["png"],
            qualities: [],
            resolutions: ["1k", "2k", "4k"],
            defaultResolution: "1k",
            requestFields: ["aspectRatio", "imageSize", "thinkingLevel"],
            inputModes: ["text-to-image", "image-to-image"],
            maxInputImages: 14,
            maxOutputs: 1,
            thinkingLevels: ["minimal", "medium", "high"],
            defaultThinkingLevel: "medium",
          },
        },
        {
          id: "openai-nano",
          model: "nano-banana-2.1",
          displayName: "OpenAI Nano",
          description: "",
          provider: "relay/image-openai",
          protocol: "openai-image",
          imageCapabilities: {
            outputFormats: [],
            qualities: ["auto", "low", "medium", "high"],
            resolutions: ["auto"],
            requestFields: ["aspect_ratio", "quality"],
            inputModes: ["text-to-image", "image-to-image"],
            maxOutputs: 1,
          },
        },
      ],
    });

    await user.click(screen.getByRole("button", { name: "图像设置" }));
    let settings = within(screen.getByRole("dialog", { name: "图像设置" }));
    expect(settings.queryByText("质量")).not.toBeInTheDocument();
    expect(settings.getByText("思考等级")).toBeInTheDocument();
    for (const name of ["中等", "清晰度 1K"])
      expect(settings.getByRole("button", { name })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    await user.click(settings.getByRole("button", { name: "高" }));
    expect(settings.getByRole("button", { name: "高" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(settings.getByRole("button", { name: "关闭图像设置" }));

    await user.click(screen.getByRole("button", { name: "选择图像模型" }));
    await user.click(await screen.findByText("OpenAI Nano"));
    await user.click(screen.getByRole("button", { name: "图像设置" }));
    settings = within(screen.getByRole("dialog", { name: "图像设置" }));
    expect(settings.queryByText("思考等级")).not.toBeInTheDocument();
    expect(settings.getByRole("button", { name: "高" })).toBeInTheDocument();
    expect(
      settings.getByRole("button", { name: "清晰度 自动" }),
    ).toHaveAttribute("aria-pressed", "true");
    const clarity = settings.getByText("清晰度");
    const quality = settings.getByText("质量");
    expect(
      clarity.compareDocumentPosition(quality) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("switches from a maximum-quality provider to Gemini Nano without throwing", async () => {
    const user = userEvent.setup();
    const detail = canvas();
    const generator = detail.content.nodes[0];
    if (!generator) throw new Error("Expected an image generator node");
    generator.data.model = "ZHENZHEN/z-image:zhenzhen-image-nb-2";
    generator.data.quality = "max";
    show(detail, [], {
      imageModels: [
        {
          id: "ZHENZHEN/z-image:zhenzhen-image-nb-2",
          model: "zhenzhen-image-nb-2",
          displayName: "ZHENZHEN Nano",
          description: "",
          provider: "ZHENZHEN/z-image",
          protocol: "openai-image",

          imageCapabilities: {
            outputFormats: ["png"],
            qualities: ["auto", "low", "medium", "high", "xhigh", "max"],
            resolutions: ["1k", "2k", "4k"],
            defaultResolution: "1k",
            requestFields: ["aspect_ratio", "quality"],
            inputModes: ["text-to-image", "image-to-image"],
            maxOutputs: 1,
          },
        },
        {
          id: "gemini-nano",
          model: "nano-banana-2.1",
          displayName: "Gemini Nano",
          description: "",
          provider: "relay/image-gemini",
          protocol: "gemini",
          imageCapabilities: {
            outputFormats: ["png"],
            qualities: [],
            resolutions: ["1k", "2k", "4k"],
            defaultResolution: "1k",
            requestFields: ["aspectRatio", "imageSize", "thinkingLevel"],
            inputModes: ["text-to-image", "image-to-image"],
            maxInputImages: 14,
            maxOutputs: 1,
            thinkingLevels: ["minimal", "medium", "high"],
            defaultThinkingLevel: "medium",
          },
        },
      ],
    });

    await user.click(screen.getByRole("button", { name: "选择图像模型" }));
    await user.click(
      await screen.findByRole("button", { name: "Gemini Nano" }),
    );

    expect(
      screen.getByRole("button", { name: "选择图像模型" }),
    ).toHaveTextContent("Gemini Nano");
    await user.click(screen.getByRole("button", { name: "图像设置" }));
    const settings = within(screen.getByRole("dialog", { name: "图像设置" }));
    expect(settings.queryByText("质量")).not.toBeInTheDocument();
    expect(settings.getByText("思考等级")).toBeInTheDocument();
    expect(settings.getByRole("button", { name: "清晰度 1K" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("saves image model, prompt, quality, format and custom dimensions from the shared controls", async () => {
    const user = userEvent.setup();
    show(canvas(), [], {
      imageModels: [
        {
          id: "image-a",
          displayName: "Image A",
          description: "",
          provider: "test",
        },
        {
          id: "image-b",
          displayName: "Image B",
          description: "",
          provider: "test",
          imageCapabilities: {
            outputFormats: ["png", "webp"],
            qualities: ["low", "medium", "high"],
            resolutions: ["1k", "2k", "4k"],
            inputModes: ["text-to-image"],
            maxOutputs: 1,
          },
        },
      ],
    });
    await user.click(screen.getByRole("button", { name: "选择图像模型" }));
    await user.click(await screen.findByRole("button", { name: "Image B" }));
    fireEvent.change(screen.getByRole("textbox", { name: "提示词" }), {
      target: { value: "a blue penguin" },
    });
    await user.click(screen.getByRole("button", { name: "图像设置" }));
    const settings = within(screen.getByRole("dialog", { name: "图像设置" }));
    expect(
      settings.getByText("自定义比例").closest("details"),
    ).not.toHaveAttribute("open");
    expect(settings.getByRole("button", { name: "清晰度 4K" })).toBeVisible();
    await user.click(settings.getByRole("button", { name: "中" }));
    await user.click(settings.getByRole("button", { name: "WebP" }));
    await user.click(settings.getByRole("button", { name: "清晰度 2K" }));
    await user.click(
      within(settings.getByRole("group", { name: "宽高比" })).getByRole(
        "button",
        { name: "16:9" },
      ),
    );
    expect(settings.getByRole("button", { name: "清晰度 2K" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(settings.getByText("自定义比例"));
    const custom = settings.getByRole("textbox", { name: "自定义宽高比" });
    fireEvent.change(custom, { target: { value: "17:0" } });
    expect(settings.getByRole("alert")).toHaveTextContent("宽高比");
    expect(custom).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(custom, {
      target: { value: "17:10" },
    });
    await user.click(settings.getByRole("button", { name: "清晰度 1K" }));
    await user.click(settings.getByRole("button", { name: "关闭图像设置" }));
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    expect(
      api.saveWorkflowCanvas.mock.calls.at(-1)?.[2].nodes[0].data,
    ).toMatchObject({
      model: "image-b",
      prompt: "a blue penguin",
      quality: "medium",
      outputFormat: "webp",
      aspectRatio: "17:10",
      resolution: "1k",
    });
    expect(
      api.saveWorkflowCanvas.mock.calls.at(-1)?.[2].nodes[0],
    ).toMatchObject({
      width: 400,
      height: 400,
    });
  });

  it.each([
    ["2:3", ["square"]],
    ["auto", []],
    ["auto", ["wide"]],
    ["auto", ["wide", "square"]],
    ["2:3", ["square"], "svg"],
    ["2:3", ["square"], "gif"],
  ] as const)(
    "runs canvas ratio %s with ordinary references %j and stored format %s",
    async (ratio, references, staleFormat?) => {
      const user = userEvent.setup();
      const sources = {
        square:
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGM4AQAAygDJmcpdfgAAAABJRU5ErkJggg==",
        wide: "iVBORw0KGgoAAAANSUhEUgAAABAAAAAJCAAAAAAeQfPuAAAAD0lEQVR4nGM4gQYYBokAAKDIcIGJzF8gAAAAAElFTkSuQmCC",
      };
      const detail = canvas();
      detail.content.nodes = detail.content.nodes.slice(0, 1);
      detail.content.edges = [];
      const node = detail.content.nodes[0];
      if (!node) throw new Error("Image generator missing");
      node.data.model = "gemini-auto";
      node.data.resolution = "2k";
      if (staleFormat) {
        node.data.outputFormat = staleFormat;
        if (staleFormat === "svg") node.data.svg = { model: "renderer" };
        else {
          node.data.frameCount = 9;
          node.data.frameDurationMs = 200;
        }
      }
      const imageModels = [
        {
          id: "gemini-auto",
          displayName: "Gemini Auto",
          description: "",
          provider: "test",
          imageCapabilities: {
            providerAspectRatio: "omit" as const,
            outputFormats: ["png", "svg", "gif"] as const,
            svg: {
              modes: ["text-to-image"] as const,
              model: "renderer",
              modelRequired: true,
              reasoningEfforts: [],
            },
            gif: {
              modes: ["text-to-image"] as const,
              frameCountRange: [2, 16] as const,
              minFrameDurationMs: 20,
            },
            resolutions: ["1k", "2k"],
            qualities: [],
            inputModes: ["text-to-image", "image-to-image"] as const,
            maxOutputs: 1,
          },
        },
      ];
      api.createImageGenerationJob.mockRejectedValueOnce(
        new Error("offline job stub"),
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          const label = url.endsWith("/wide") ? "wide" : "square";
          return {
            ok: true,
            blob: async () =>
              new Blob(
                [
                  Uint8Array.from(atob(sources[label]), (byte) =>
                    byte.charCodeAt(0),
                  ),
                ],
                { type: "image/png" },
              ),
          };
        }),
      );
      const { container } = show(detail, [], { imageModels });
      const composer = container.querySelector<HTMLElement>(
        '[data-generator-composer="image"]',
      );
      const upload =
        composer?.querySelector<HTMLInputElement>('input[type="file"]');
      if (!composer || !upload) throw new Error("Image composer missing");
      for (const label of references) {
        api.uploadFile.mockResolvedValueOnce({ asset: { id: label } });
        const bytes = Uint8Array.from(atob(sources[label]), (byte) =>
          byte.charCodeAt(0),
        );
        fireEvent.click(
          within(composer).getByRole("button", { name: "上传参考图" }),
        );
        fireEvent.click(screen.getByRole("menuitem", { name: "上传图片" }));
        await user.upload(
          upload,
          new File([bytes], `${label}.png`, { type: "image/png" }),
        );
        await waitFor(() =>
          expect(
            within(composer).getByRole("button", { name: "生成图片" }),
          ).toBeEnabled(),
        );
      }
      if (staleFormat) {
        fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
        await waitFor(() =>
          expect(screen.getByText("已保存")).toBeInTheDocument(),
        );
        const saved =
          api.saveWorkflowCanvas.mock.calls.at(-1)?.[2].nodes[0].data;
        expect(saved).toMatchObject({ outputFormat: "png" });
        for (const key of ["svg", "frameCount", "frameDurationMs"])
          expect(JSON.parse(JSON.stringify(saved))).not.toHaveProperty(key);
      }
      const trigger = within(composer).getByRole("button", {
        name: "图像设置",
      });
      await user.click(trigger);
      const settings = within(screen.getByRole("dialog", { name: "图像设置" }));
      const custom = settings.getByRole("textbox", {
        name: "自定义宽高比",
        hidden: true,
      });
      expect(custom.closest(".nokey")).toBeInTheDocument();
      const shortcut = vi.fn((event: KeyboardEvent) => event.preventDefault());
      window.addEventListener("keydown", shortcut);
      try {
        for (const [key, modifier] of [
          ["Shift", "shiftKey"],
          ["Meta", "metaKey"],
          ["Control", "ctrlKey"],
        ] as const)
          expect(fireEvent.keyDown(custom, { key, [modifier]: true })).toBe(
            true,
          );
        expect(shortcut).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener("keydown", shortcut);
      }
      const buttons = within(settings.getByRole("group", { name: "宽高比" }));
      expect(
        buttons.getAllByRole("button").map((button) => button.textContent),
      ).toEqual(["1:1", "3:2", "2:3", "4:3", "3:4", "9:16", "16:9", "自动"]);
      const choice = buttons.getByRole("button", {
        name: ratio === "auto" ? "自动" : ratio,
      });
      await user.click(choice);
      expect(choice).toHaveAttribute("aria-pressed", "true");
      if (ratio === "auto") {
        expect(
          settings.getByText(
            references.length
              ? "自动时由供应商/模型选择比例，不保证保持参考图比例。"
              : "自动时由供应商选择比例。",
          ),
        ).toBeInTheDocument();
        expect(settings.getByLabelText("宽度")).toHaveValue("auto");
        expect(settings.getByLabelText("高度")).toHaveValue("auto");
      }
      expect(settings.queryByRole("alert")).not.toBeInTheDocument();
      await user.click(settings.getByRole("button", { name: "关闭图像设置" }));
      if (ratio === "auto") expect(trigger).toHaveTextContent("自动");
      await user.click(
        within(composer).getByRole("button", { name: "生成图片" }),
      );
      await waitFor(() =>
        expect(api.createImageGenerationJob).toHaveBeenCalledOnce(),
      );
      const payload = api.createImageGenerationJob.mock.calls[0]?.[1];
      expect(payload).toHaveProperty("prompt", "draw a penguin");
      if (references.length) {
        expect(payload.input_images).toEqual(
          references.map((label) => `data:image/png;base64,${sources[label]}`),
        );
      } else expect(payload).not.toHaveProperty("input_images");
      expect(payload).toHaveProperty("resolution", "2k");
      if (staleFormat) {
        expect(payload.output_format).toBe("png");
        for (const key of ["svg", "frame_count", "frame_duration_ms"])
          expect(JSON.parse(JSON.stringify(payload))).not.toHaveProperty(key);
      }
      if (ratio === "auto") {
        expect(payload).toHaveProperty("aspect_ratio_mode", "provider");
        expect(payload).not.toHaveProperty("aspect_ratio");
        expect(payload).not.toHaveProperty("size");
      } else {
        expect(payload).toHaveProperty("aspect_ratio", ratio);
        expect(payload).not.toHaveProperty("aspect_ratio_mode");
      }
      expect(
        api.saveWorkflowCanvas.mock.calls.at(-1)?.[2].nodes[0].data.aspectRatio,
      ).toBe(ratio);
      await screen.findByRole("alert");
    },
  );

  it("restores canvas Auto across model switching and saved document reload", async () => {
    const user = userEvent.setup();
    const detail = canvas();
    const supported = {
      id: "ratio",
      displayName: "Ratio Model",
      description: "",
      provider: "test",
      imageCapabilities: {
        providerAspectRatio: "omit" as const,
        outputFormats: [],
        resolutions: ["1k"],
        qualities: [],
        inputModes: ["text-to-image"] as const,
        maxOutputs: 1,
      },
    };
    const unsupported = {
      ...supported,
      id: "no-ratio",
      displayName: "No Ratio Model",
      imageCapabilities: {
        aspectRatios: [],
        outputFormats: [],
        resolutions: ["1k"],
        qualities: [],
        inputModes: ["text-to-image"] as const,
        maxOutputs: 1,
      },
    };
    const generator = detail.content.nodes[0];
    if (!generator) throw new Error("Image generator missing");
    generator.data.model = supported.id;
    const imageModels = [supported, unsupported];
    const view = show(detail, [], { imageModels });
    const open = async () => {
      await user.click(screen.getByRole("button", { name: "图像设置" }));
      return within(screen.getByRole("dialog", { name: "图像设置" }));
    };
    const switchTo = async (label: string) => {
      await user.click(screen.getByRole("button", { name: "选择图像模型" }));
      await user.click(await screen.findByRole("button", { name: label }));
    };
    const settings = await open();
    await user.click(
      within(settings.getByRole("group", { name: "宽高比" })).getByRole(
        "button",
        { name: "自动" },
      ),
    );
    await user.click(settings.getByRole("button", { name: "关闭图像设置" }));
    await switchTo(unsupported.displayName);
    const unsupportedSettings = await open();
    expect(
      unsupportedSettings.queryByRole("group", { name: "宽高比" }),
    ).not.toBeInTheDocument();
    expect(
      unsupportedSettings.queryByText("自定义比例"),
    ).not.toBeInTheDocument();
    await user.click(
      unsupportedSettings.getByRole("button", { name: "关闭图像设置" }),
    );
    await switchTo(supported.displayName);
    fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
    await waitFor(() => expect(screen.getByText("已保存")).toBeInTheDocument());
    const content = workflowCanvasContentSchema.parse(
      JSON.parse(JSON.stringify(api.saveWorkflowCanvas.mock.calls.at(-1)?.[2])),
    );
    expect(content.nodes[0]?.data.aspectRatio).toBe("auto");
    expect(
      content.nodes[0]?.data.imageSettingsByModel?.[unsupported.id]
        ?.aspectRatio,
    ).toBeUndefined();
    view.unmount();
    show({ ...detail, content, version: 2 }, [], { imageModels });
    expect(
      within((await open()).getByRole("group", { name: "宽高比" })).getByRole(
        "button",
        { name: "自动" },
      ),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("disables canvas Auto for a fixed-only interface without silently submitting a stale Auto choice", async () => {
    const user = userEvent.setup();
    const detail = canvas();
    const node = detail.content.nodes[0];
    if (!node) throw new Error("Image generator missing");
    node.data.model = "fixed-fixture";
    node.data.aspectRatio = "auto";
    show(detail, [], {
      imageModels: [
        {
          id: "fixed-fixture",
          displayName: "Fixed",
          description: "",
          provider: "test",
        },
      ],
    });
    const generate = screen.getByRole("button", { name: "生成图片" });
    expect(generate).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "图像设置" }));
    const dialog = within(screen.getByRole("dialog", { name: "图像设置" }));
    expect(
      within(dialog.getByRole("group", { name: "宽高比" })).getByRole(
        "button",
        { name: "自动" },
      ),
    ).toBeDisabled();
    expect(
      dialog.getByText(
        "当前模型接口不支持供应商自动宽高比，请选择固定宽高比。",
      ),
    ).toBeVisible();
    expect(api.createImageGenerationJob).not.toHaveBeenCalled();
    await user.click(
      within(dialog.getByRole("group", { name: "宽高比" })).getByRole(
        "button",
        { name: "2:3" },
      ),
    );
    expect(generate).toBeEnabled();
  });

  it("isolates settings by complete model ID after reopening and submits only Gemini options", async () => {
    const user = userEvent.setup();
    const detail = canvas();
    const node = detail.content.nodes[0];
    if (!node) throw new Error("Expected an image generator node");
    const gpt = {
      id: "relay/first:gpt-image-1",
      model: "gpt-image-1",
      displayName: "GPT One",
      provider: "first",
      description: "",
      protocol: "openai-image",
      imageCapabilities: resolveImageCapabilitiesForProtocol(
        "gpt-image-1",
        "openai",
      ),
    };
    const gptTwo = {
      ...gpt,
      id: "relay/second:gpt-image-1",
      displayName: "GPT Two",
      provider: "second",
    };
    const gemini = {
      id: "relay/third:gemini",
      model: "gemini-3-pro-image-preview",
      displayName: "Gemini",
      provider: "third",
      description: "",
      protocol: "gemini",
    };
    const imageModels = [gpt, gptTwo, gemini];
    Object.assign(node.data, {
      model: gpt.id,
      outputFormat: "webp",
      outputCompression: 55,
      quality: "medium",
      aspectRatio: "16:9",
      resolution: "2k",
    });
    const view = show(detail, [], { imageModels });
    const select = async (name: string) => {
      await user.click(screen.getByRole("button", { name: "选择图像模型" }));
      await user.click(await screen.findByRole("button", { name }));
    };
    const save = async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存画布" }));
      await waitFor(() =>
        expect(screen.getByText("已保存")).toBeInTheDocument(),
      );
      return workflowCanvasContentSchema.parse(
        JSON.parse(
          JSON.stringify(api.saveWorkflowCanvas.mock.calls.at(-1)?.[2]),
        ),
      );
    };
    await select("GPT Two");
    await select("Gemini");
    const stored = await save();
    expect(stored.nodes[0]?.data).toMatchObject({
      model: gemini.id,
      prompt: node.data.prompt,
      imageSettingsByModel: {
        [gpt.id]: {
          outputFormat: "webp",
          outputCompression: 55,
          quality: "medium",
          aspectRatio: "16:9",
        },
      },
    });
    expect(
      stored.nodes[0]?.data.imageSettingsByModel?.[gptTwo.id]?.outputFormat,
    ).toBeUndefined();
    view.unmount();
    show({ ...detail, content: stored, version: 2 }, [], { imageModels });
    api.createImageGenerationJob.mockRejectedValueOnce(
      new Error("mock job failure"),
    );
    await user.click(screen.getByRole("button", { name: "生成图片" }));
    await waitFor(() =>
      expect(api.createImageGenerationJob).toHaveBeenCalled(),
    );
    const payload = JSON.parse(
      JSON.stringify(api.createImageGenerationJob.mock.calls.at(-1)?.[1]),
    );
    expect(payload).toMatchObject({
      model: gemini.id,
      aspect_ratio: "1:1",
      prompt: node.data.prompt,
    });
    for (const field of [
      "output_format",
      "output_compression",
      "quality",
      "provider_options",
    ])
      expect(payload).not.toHaveProperty(field);
    await screen.findByRole("alert");
    await select("GPT One");
    expect((await save()).nodes[0]?.data).toMatchObject({
      model: gpt.id,
      outputFormat: "webp",
      quality: "medium",
      aspectRatio: "3:2",
    });
  });

  it("normalizes a changed video model and submits the selected video parameters", async () => {
    const detail = canvas();
    detail.content.nodes = [
      {
        id: "video",
        type: "video-generator",
        position: { x: 0, y: 0 },
        data: { label: "Video", prompt: "animate", outputs: [] },
      },
    ];
    detail.content.edges = [];
    const limits = {
      maxDuration: 8,
      allowedDurations: [4, 8],
      defaultDuration: 4,
      allowedAspectRatios: ["16:9", "9:16"],
      maxResolution: "1080p" as const,
      maxInputImages: 2,
    };
    show(detail, [
      {
        id: "video-a",
        displayName: "Video A",
        description: "",
        provider: "test",
        limits,
      },
      {
        id: "video-b",
        displayName: "Video B",
        description: "",
        provider: "test",
        limits,
      },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "选择视频模型" }));
    fireEvent.click(screen.getByRole("button", { name: "Video B" }));
    fireEvent.click(screen.getByRole("button", { name: "视频参数" }));
    const aspect = screen.getByRole("button", { name: "9:16" });
    expect(aspect.closest('[role="dialog"]')).toHaveClass(
      "nodrag",
      "nopan",
      "nowheel",
      "nokey",
    );
    fireEvent.click(aspect);
    const duration = screen.getByRole("slider", { name: "Duration" });
    expect(duration).toHaveAttribute("aria-valuenow", "4");
    fireEvent.keyDown(duration, { key: "ArrowRight" });
    expect(duration).toHaveAttribute("aria-valuenow", "8");
    fireEvent.click(screen.getByRole("button", { name: "1080p" }));
    fireEvent.click(screen.getByRole("button", { name: "视频参数" }));
    expect(document.querySelector('[data-generator-kind="video"]')).toHaveStyle(
      {
        width: "225px",
        height: "400px",
      },
    );
    api.createVideoGenerationJob.mockResolvedValue({
      job: { id: "video-job", status: "queued" },
    });
    api.fetchJob.mockResolvedValue({
      job: { id: "video-job", status: "queued" },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "提示词" }), {
      key: "Enter",
    });
    await waitFor(() =>
      expect(api.createVideoGenerationJob).toHaveBeenCalledWith(
        "token",
        expect.objectContaining({
          model: "video-b",
          aspect_ratio: "9:16",
          duration: 8,
          resolution: "1080p",
        }),
      ),
    );
    expect(
      api.saveWorkflowCanvas.mock.calls[0]?.[2].nodes[0].data,
    ).toMatchObject({
      model: "video-b",
      aspectRatio: "9:16",
      duration: 8,
      resolution: "1080p",
    });
  });
  it.each(["finalize", "upscale"])(
    "prepares %s from a persisted result without stale options or immediate submission",
    async (operation) => {
      const sourceModel = "ZHENZHEN/z-video:seedance-2.5-standard-t2v";
      const finalModel =
        operation === "finalize"
          ? "ZHENZHEN/z-video:seedance-2.5-standard-draft-to-video"
          : "ZHENZHEN/z-video:zhenzhen-upscaler";
      const detail = canvas();
      detail.content.nodes = [
        {
          id: "video",
          type: "video-generator",
          position: { x: 0, y: 0 },
          data: {
            label: "Draft",
            model: sourceModel,
            prompt: "scene",
            duration: 30,
            resolution: "1080p",
            aspectRatio: "16:9",
            currentOutputId: "draft",
            outputs: [
              {
                id: "draft",
                assetId: "draft-asset",
                jobId: "draft-job",
                width: 1280,
                height: 720,
                mimeType: "video/mp4",
                createdAt: "2026-11-17T00:00:00Z",
                sourceModel,
                providerOptions: { zhenzhen: { metadata: { draft: true } } },
                providerMetadata: { taskId: "draft-task" },
              },
            ],
          },
        },
      ];
      detail.content.edges = [];
      detail.content = workflowCanvasContentSchema.parse(detail.content);
      const videoModels = [sourceModel, finalModel].map((id) => {
        const profile = getZhenzhenVideoModel(id.split(":")[1] ?? "");
        if (!profile) throw new Error("Expected video profile");
        return { ...profile, id, provider: "ZHENZHEN/z-video" };
      });
      show(detail, videoModels);
      fireEvent.click(
        screen.getByRole("button", {
          name:
            operation === "finalize" ? "用此样片准备成片" : "对此视频准备超分",
        }),
      );
      expect(api.createVideoGenerationJob).not.toHaveBeenCalled();
      api.createVideoGenerationJob.mockResolvedValue({
        job: { id: "final-job", status: "queued" },
      });
      api.fetchJob.mockResolvedValue({
        job: { id: "final-job", status: "queued" },
      });
      fireEvent.click(screen.getByRole("button", { name: "生成视频" }));
      await waitFor(() =>
        expect(api.createVideoGenerationJob).toHaveBeenCalledOnce(),
      );
      const request = api.createVideoGenerationJob.mock.calls[0]?.[1];
      expect(request).toMatchObject({
        model: finalModel,
        prompt: "",
        provider_options: {
          zhenzhen: {
            metadata:
              operation === "finalize"
                ? { draft_task_id: "draft-task" }
                : {
                    content: [
                      {
                        type: "video_url",
                        video_url: { url: localMediaUrl("", "draft-asset") },
                      },
                    ],
                  },
          },
        },
      });
      expect(request).not.toHaveProperty("duration");
      expect(request).not.toHaveProperty("resolution");
      expect(request).not.toHaveProperty("aspect_ratio");
    },
  );
});
