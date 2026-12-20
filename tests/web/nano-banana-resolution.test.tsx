import "@testing-library/jest-dom/vitest";
import { ImageGenerationSettingsForm } from "@/components/canvas/image-generation-settings-form";
import { ImageModelPreferencePopover } from "@/components/image-model-preference";
import { GenerationComposer } from "@/components/workflow/nodes/generation-composer";
import { WorkflowCanvasContext } from "@/components/workflow/workflow-context";
import { type ImageModelInfo, fetchImageModels } from "@/lib/server-api";
import {
  calculateImageSizeForModel,
  getImageModelCapabilities,
  getImageParameterChoices,
  normalizeWorkflowImageSettings,
  resolveImageOptionsForModel,
} from "@/providers/image-options";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getZhenzhenImageCapabilities } from "@zora/addon-zhenzhen/image-options";
import { resolveImageCapabilitiesForProtocol } from "@zora/shared";
import { useRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/lib/server-api", () => ({ fetchImageModels: vi.fn() }));

function catalogModels(native: string, displayName: string) {
  const catalogModel = {
    model: "vendor-nano",
    capabilityModel: native,
    description: "",
    provider: "relay",
  };
  return {
    openai: {
      ...catalogModel,
      id: `relay/images:vendor-${native}`,
      displayName: `OpenAI ${displayName}`,
      protocol: "openai-image",
      imageCapabilities: resolveImageCapabilitiesForProtocol(native, "openai"),
    },
    gemini: {
      ...catalogModel,
      id: `relay/gemini:vendor-${native}`,
      displayName: `Gemini ${displayName}`,
      protocol: "gemini",
      imageCapabilities: resolveImageCapabilitiesForProtocol(native, "gemini"),
    },
  } satisfies Record<string, ImageModelInfo>;
}

const nano3 = catalogModels("gemini-nano-banana-3", "Nano 3");
const nano21 = catalogModels("gemini-nano-banana-2.1", "Nano 2.1");
const pro = catalogModels("nano-banana-pro", "Nano Pro");
const older = {
  ...nano21.openai,
  id: "relay/images:gemini-2.5-flash-image",
  model: "gemini-2.5-flash-image",
  capabilityModel: "gemini-2.5-flash-image",
  displayName: "OpenAI Nano 2",
  imageCapabilities: resolveImageCapabilitiesForProtocol(
    "gemini-2.5-flash-image",
    "openai",
  ),
};
const preferenceKey = "zora:image-model-preference";

afterEach(() => {
  cleanup();
  localStorage.removeItem(preferenceKey);
});

function CanvasSettings({ model }: { model: ImageModelInfo }) {
  const [resolution, setResolution] = useState(
    normalizeWorkflowImageSettings(model.id, model, {}, "text-to-image")
      .resolution ?? "",
  );
  const noop = () => {};
  return (
    <ImageGenerationSettingsForm
      currentModel={model}
      choices={getImageParameterChoices(model.id, model)}
      ratio="wide"
      resolution={resolution}
      customRatio=""
      sizeError={null}
      dimensions={calculateImageSizeForModel(
        { model: model.id, aspectRatio: "16:9", resolution },
        model,
      )}
      quality="high"
      thinkingLevel="medium"
      outputFormat={undefined}
      outputOptions={{}}
      imageMode="text-to-image"
      handleResolutionChange={setResolution}
      handleAspectRatioChange={noop}
      handleCustomRatioChange={noop}
      handleQualityChange={noop}
      handleThinkingLevelChange={noop}
      handleOutputFormatChange={noop}
      handleOutputOptionsChange={noop}
    />
  );
}

const tier = (name: string) =>
  screen.getByRole("button", { name: `清晰度 ${name}` });

it("generates with the legacy model while the node still stores 8K", async () => {
  const runNode = vi.fn();
  const model = nano21.gemini;
  const data = {
    label: "Landscape generator",
    model: model.id,
    resolution: "8k",
    aspectRatio: "16:9",
    prompt: "Draw a landscape",
  };
  const user = userEvent.setup();
  render(
    <WorkflowCanvasContext.Provider
      value={{
        accessToken: "fixture",
        canvas: {} as never,
        nodesRef: { current: [] },
        edgesRef: { current: [] },
        setEdges: vi.fn(),
        cancelJob: vi.fn(),
        imageModels: [model],
        videoModels: [],
        availableImages: [],
        startImageSelection: vi.fn(),
        uploadImage: vi.fn(),
        updateNodeData: vi.fn(),
        resolveIncomingImages: () => [],
        runNode,
        selectOutput: vi.fn(),
        addonHost: {},
        addonCanvasContexts: {},
      }}
    >
      <GenerationComposer
        id="generator"
        data={data}
        isVideo={false}
        position={{ x: 0, y: 0 }}
      />
    </WorkflowCanvasContext.Provider>,
  );
  const settings = screen.getByRole("button", { name: "图像设置" });
  await user.click(settings);
  expect(tier("1K")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "关闭图像设置" }));
  const generate = screen.getByRole("button", { name: "生成图片" });
  expect(generate).toBeEnabled();
  await user.click(generate);
  expect(runNode).toHaveBeenCalledExactlyOnceWith("generator");
  expect(data.resolution).toBe("8k");
});

it.each([
  [nano21.openai, "自动", "2752", "1536"],
  [nano21.gemini, "1K", "2752", "1536"],
  [pro.openai, "自动", "2752", "1536"],
  [pro.gemini, "2K", "2752", "1536"],
] as const)(
  "shows the catalog tiers and preview dimensions for $displayName",
  async (model, defaultTier, width, height) => {
    const user = userEvent.setup();
    render(<CanvasSettings model={model} />);
    expect(tier(defaultTier)).toHaveAttribute("aria-pressed", "true");
    for (const value of ["1K", "2K", "4K", "自动"])
      expect(tier(value)).toBeEnabled();
    await user.click(tier("2K"));
    expect(screen.getByLabelText("宽度")).toHaveValue(width);
    expect(screen.getByLabelText("高度")).toHaveValue(height);
    await user.click(tier("自动"));
    expect(screen.getByLabelText("宽度")).toHaveValue("auto");
    expect(screen.getByLabelText("高度")).toHaveValue("auto");
  },
);

it.each([
  [nano3.openai, nano21.openai, "自动"],
  [nano3.gemini, nano21.gemini, "1K"],
] as const)(
  "offers 8K for $displayName and falls back on switch to Nano 2.1",
  async (model, legacy, defaultTier) => {
    const user = userEvent.setup();
    render(<CanvasSettings model={model} />);
    expect(tier(defaultTier)).toHaveAttribute("aria-pressed", "true");
    const buttons = ["1K", "2K", "4K", "8K", "自动"].map(tier);
    expect(
      buttons.map((button) => button.querySelectorAll("circle").length),
    ).toEqual([1, 4, 9, 16, 0]);
    await user.click(tier("8K"));
    expect(screen.getByLabelText("宽度")).toHaveValue("10880");
    expect(screen.getByLabelText("高度")).toHaveValue("6120");
    const value = normalizeWorkflowImageSettings(
      model.id,
      model,
      { resolution: "8k" },
      "text-to-image",
    );
    expect(value.resolution).toBe("8k");
    expect(
      normalizeWorkflowImageSettings(legacy.id, legacy, value, "text-to-image")
        .resolution,
    ).toBe(legacy.imageCapabilities.defaultResolution);
  },
);

it("recovers Nano 3 SVG, backgrounds, upscale and tiers before capabilities arrive", () => {
  const model = "relay:gemini-nano-banana-3";
  const gemini = {
    id: model,
    displayName: "Nano 3",
    description: "",
    provider: "relay",
    protocol: "gemini",
  };
  for (const info of [gemini, undefined]) {
    expect(getImageModelCapabilities(model, info)).toMatchObject({
      outputFormats: ["png", "svg"],
      backgrounds: ["auto", "opaque", "transparent"],
      nativeUpscale: true,
      resolutions: ["1k", "2k", "4k", "8k", "auto"],
    });
    expect(getImageParameterChoices(model, info).formats).toEqual([
      "png",
      "svg",
    ]);
    expect(
      resolveImageOptionsForModel({ model, aspectRatio: "16:9" }, info),
    ).toMatchObject({ resolution: "1k" });
  }
});

it("renders both Nano 3 alias routes with server defaults and identical 8K dimensions", async () => {
  const user = userEvent.setup();
  const capabilityModel = "gemini-nano-banana-3-8k";
  const alias = "my-nb3-fast";
  for (const route of [
    {
      protocol: "openai-image",
      defaultTier: "自动",
      defaultResolution: "auto",
      requestFields: [
        "aspect_ratio",
        "image_size",
        "thinking_level",
        "background",
        "task",
        "image[]",
      ],
    },
    {
      protocol: "gemini",
      defaultTier: "1K",
      defaultResolution: "1k",
      requestFields: [
        "contents",
        "aspectRatio",
        "imageSize",
        "thinkingLevel",
        "background",
        "task",
      ],
    },
  ] as const) {
    const { protocol, defaultTier, defaultResolution, requestFields } = route;
    const provider = `relay/${protocol}`;
    const model: ImageModelInfo = {
      id: `${provider}:${alias}`,
      model: alias,
      capabilityModel,
      displayName: alias,
      description: "",
      provider,
      protocol,
      imageCapabilities: {
        ...resolveImageCapabilitiesForProtocol(
          capabilityModel,
          protocol === "gemini" ? "gemini" : "openai",
        ),
        defaultResolution,
        requestFields,
      },
    };
    expect(getImageModelCapabilities(model.id, model)).toBe(
      model.imageCapabilities,
    );
    const view = render(<CanvasSettings model={model} />);
    expect(tier(defaultTier)).toHaveAttribute("aria-pressed", "true");
    for (const value of ["1K", "2K", "4K", "8K", "自动"])
      expect(tier(value)).toBeEnabled();
    const thinking = within(screen.getByLabelText("思考等级"));
    for (const name of ["最低", "中等", "高"])
      expect(thinking.getByRole("button", { name })).toBeEnabled();
    const format = within(screen.getByRole("group", { name: "输出格式" }));
    for (const name of ["PNG", "SVG"])
      expect(format.getByRole("button", { name })).toBeEnabled();
    const background = within(screen.getByRole("group", { name: "背景" }));
    for (const name of ["自动", "透明", "不透明"])
      expect(background.getByRole("button", { name })).toBeEnabled();
    expect(
      screen.queryByRole("group", { name: "质量" }),
    ).not.toBeInTheDocument();
    await user.click(tier("8K"));
    expect(screen.getByLabelText("宽度")).toHaveValue("10880");
    expect(screen.getByLabelText("高度")).toHaveValue("6120");
    expect(model.model).toBe(alias);
    view.unmount();
  }
});

it.each([
  nano3.openai,
  catalogModels("gemini-nano-banana-3-8k", "Nano 3 8K").openai,
])(
  "shows the declared thinking, output formats, and backgrounds for $displayName",
  (model) => {
    render(<CanvasSettings model={model} />);
    const thinking = within(screen.getByLabelText("思考等级"));
    for (const name of ["最低", "中等", "高"])
      expect(thinking.getByRole("button", { name })).toBeEnabled();
    expect(thinking.getByRole("button", { name: "中等" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const format = within(screen.getByRole("group", { name: "输出格式" }));
    for (const name of ["PNG", "SVG"])
      expect(format.getByRole("button", { name })).toBeEnabled();
    const background = within(screen.getByRole("group", { name: "背景" }));
    for (const name of ["自动", "透明", "不透明"])
      expect(background.getByRole("button", { name })).toBeEnabled();
    expect(
      screen.queryByRole("group", { name: "质量" }),
    ).not.toBeInTheDocument();
  },
);

it.each([nano21, pro, nano3])(
  "uses $openai.displayName catalog tiers in chat and clears unsupported tiers on model switch",
  async ({ openai, gemini }) => {
    const user = userEvent.setup();
    vi.mocked(fetchImageModels).mockResolvedValue({
      models: [openai, gemini, older],
    });
    localStorage.setItem(
      preferenceKey,
      JSON.stringify({
        mode: "manual",
        models: [openai.id],
        params: { resolution: openai === nano3.openai ? "8k" : "auto" },
      }),
    );
    function ChatPreference() {
      const anchorRef = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button" ref={anchorRef}>
            偏好
          </button>
          <ImageModelPreferencePopover
            open
            onClose={() => {}}
            anchorRef={anchorRef}
          />
        </>
      );
    }
    render(<ChatPreference />);
    const trigger = screen.getByRole("button", { name: "模型" });
    await waitFor(() => expect(trigger).toHaveTextContent(openai.displayName));
    async function selectModel(model: ImageModelInfo) {
      await user.click(trigger);
      await user.click(
        await screen.findByRole("button", { name: model.displayName }),
      );
    }
    expect(tier(openai === nano3.openai ? "8K" : "自动")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    for (const model of [openai, gemini]) {
      await selectModel(model);
      for (const value of ["1K", "2K", "4K", "自动"])
        expect(tier(value)).toBeEnabled();
      const selected = openai === nano3.openai ? "8K" : "2K";
      await user.click(tier(selected));
      expect(tier(selected)).toHaveAttribute("aria-pressed", "true");
    }
    await selectModel(older);
    expect(
      screen.queryByRole("button", {
        name: `清晰度 ${openai === nano3.openai ? "8K" : "2K"}`,
      }),
    ).not.toBeInTheDocument();
    expect(tier("自动")).toHaveAttribute("aria-pressed", "true");
    expect(
      JSON.parse(localStorage.getItem(preferenceKey) ?? "{}").params,
    ).not.toHaveProperty("resolution");
  },
);

it("shows the declared quality choices for Zhenzhen 2.5 low-price without a format picker", () => {
  const native = "zhenzhen-image-g-v2.5-lowprice";
  const model = {
    id: `ZHENZHEN/z-image:${native}`,
    model: native,
    displayName: native,
    provider: "zhenzhen",
    description: "",
    imageCapabilities: getZhenzhenImageCapabilities(native).imageCapabilities,
  };
  render(<CanvasSettings model={model} />);
  expect(
    within(screen.getByRole("group", { name: "质量" })).getByRole("button", {
      name: "最高",
    }),
  ).toBeEnabled();
  expect(
    screen.queryByRole("group", { name: "输出格式" }),
  ).not.toBeInTheDocument();
});

it.each([
  "gemini-2.5-flash-image",
  "gemini-3.1-flash-image",
  "gemini-3-pro-image",
  "nano-banana-2.1",
])("hides the single PNG format selector for %s", (native) => {
  const { gemini } = catalogModels(native, native);
  expect(getImageParameterChoices(gemini.id, gemini).formats).toEqual(["png"]);
  render(<CanvasSettings model={gemini} />);
  expect(
    screen.queryByRole("group", { name: "输出格式" }),
  ).not.toBeInTheDocument();
});
