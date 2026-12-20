// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { MidjourneyCapsuleSlider } from "@/components/workflow/midjourney/midjourney-capsule-slider";
import { MidjourneyImageSettingsPopover } from "@/components/workflow/midjourney/midjourney-image-settings-popover";
import {
  applyMidjourneyVersionPatch,
  countActiveMidjourneyAdvancedParams,
  countSecondaryMidjourneyAdvancedParams,
  midjourneyImageRefs,
  midjourneySubmissionParams,
  resetMidjourneyAdvancedParams,
} from "@/components/workflow/midjourney/midjourney-param-helpers";
import { MidjourneyReferences } from "@/components/workflow/midjourney/midjourney-references";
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
import { mjParamsSchema } from "@zora/shared";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { workflowCanvasFixture } from "./helpers/workflow-canvas-state";
import { getApi, getFlow, show } from "./workflow-canvas.fixtures";

const flow = getFlow();
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const selectNode = (id: string) =>
  act(() =>
    flow.props.onNodesChange?.([{ id, type: "select", selected: true }]),
  );
const imageCanvas = (
  data: Record<string, unknown> = {},
  size = { width: 320, height: 220 },
) =>
  workflowCanvasFixture(
    {},
    {
      nodes: [
        {
          id: "image",
          type: "image-generator",
          position: { x: -260, y: 80 },
          ...size,
          data: { label: "图片", prompt: "a quiet garden", ...data },
        },
      ],
      edges: [],
    },
  );
const connection = {
  connectionId: "mj-a",
  displayName: "MJ Alpha",
  defaultSpeedMode: "fast" as const,
};

const savedDownloadId = "00000000-0000-4000-8000-000000000336";
const recoveryData = {
  model: "midjourney:v7",
  mjParams: { connectionId: connection.connectionId },
};
const liveImage = () =>
  flow.props.nodes?.find((node) => node.id === "image")?.data;
const downloadLabel = "重新下载图片（不扣费）";
const abandonLabel = "放弃旧图并重新生成";

it("renders the downloading title and overlay", () => {
  show(
    imageCanvas({ ...recoveryData, status: "running", mjProgress: "下载中" }),
  );
  expect(screen.getByText("Midjourney · 下载中")).toBeInTheDocument();
  expect(screen.getByText("正在下载成图")).toBeInTheDocument();
});

it("reuses the saved job and calls only the free download endpoint", async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: true,
    json: async () => ({ job: { id: savedDownloadId, status: "running" } }),
  }));
  vi.stubGlobal("fetch", fetch);
  show(
    imageCanvas({
      ...recoveryData,
      status: "failed",
      recoverableDownloadJobId: savedDownloadId,
    }),
  );
  expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: downloadLabel }));
  await waitFor(() =>
    expect(liveImage()).toMatchObject({
      jobId: savedDownloadId,
      mjProgress: "下载中",
      recoverableDownloadJobId: undefined,
    }),
  );
  expect(
    fetch.mock.calls.filter(([, init]) => init?.method === "POST"),
  ).toEqual([
    [
      expect.stringContaining(
        `/api/midjourney/jobs/${savedDownloadId}/retry-download`,
      ),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ canvasId: "canvas-1", nodeId: "image" }),
      }),
    ],
  ]);
});

it.each([true, false])(
  "confirms abandonment, preserves cancellation, and restores the prior download after failure (save fails: %s)",
  async (saveFails) => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({ message: "isolated 503" }, { status: 503 })
        : Response.json({ definitions: [] }),
    );
    vi.stubGlobal("fetch", fetch);
    const submissions = () =>
      fetch.mock.calls.filter(([, init]) => init?.method === "POST");
    const nativeConfirm = vi.fn();
    vi.stubGlobal("confirm", nativeConfirm);
    show(
      imageCanvas({
        ...recoveryData,
        status: "failed",
        recoverableDownloadJobId: savedDownloadId,
      }),
      [],
      { midjourneyConnections: [connection] },
    );
    const open = async () => {
      fireEvent.click(screen.getByRole("button", { name: abandonLabel }));
      return screen.findByRole("dialog", { name: "已有已生成的图片" });
    };
    fireEvent.click(within(await open()).getByRole("button", { name: "取消" }));
    await act(async () => {});
    expect(liveImage()?.recoverableDownloadJobId).toBe(savedDownloadId);
    expect(submissions()).toHaveLength(0);
    if (saveFails)
      getApi().saveWorkflowCanvas.mockRejectedValueOnce(
        new Error("persist failed"),
      );
    fireEvent.click(
      within(await open()).getByRole("button", { name: abandonLabel }),
    );
    await waitFor(() => {
      expect(
        screen
          .getAllByRole("alert")
          .some((item) =>
            item.textContent?.includes(
              saveFails ? "保存画布状态失败" : "isolated 503",
            ),
          ),
      ).toBe(true);
      expect(liveImage()?.recoverableDownloadJobId).toBe(savedDownloadId);
    });
    expect(nativeConfirm).not.toHaveBeenCalled();
    if (saveFails) expect(submissions()).toHaveLength(0);
    else {
      expect(submissions()).toHaveLength(1);
      expect(submissions()[0]?.[0]).toContain("/api/midjourney/jobs/imagine");
      expect(JSON.parse(String(submissions()[0]?.[1]?.body)).mjRunKey).not.toBe(
        savedDownloadId,
      );
    }
  },
);

it("hides the virtual group when no enabled Midjourney connections exist", async () => {
  show(imageCanvas());
  selectNode("image");
  fireEvent.click(screen.getByRole("button", { name: "选择图像模型" }));
  expect(
    screen.queryByText("Midjourney", { selector: "div" }),
  ).not.toBeInTheDocument();
  expect(
    document.querySelector("[data-generator-composer]"),
  ).toBeInTheDocument();
});

it("switches into MJ without losing prompt, edges or ordinary settings and renders the flat editor", async () => {
  const detail = imageCanvas({
    imageSettingsByModel: {
      ordinary: { resolution: "2k", aspectRatio: "4:3" },
    },
  });
  detail.content.edges = [
    {
      id: "image-edge",
      source: "image-input",
      sourceHandle: "image",
      target: "image",
      targetHandle: "image",
    },
    {
      id: "text-edge",
      source: "text",
      sourceHandle: "text",
      target: "image",
      targetHandle: "text",
    },
  ];
  show(detail, [], {
    imageModels: [
      {
        id: "ordinary",
        model: "ordinary",
        providerId: "fixture",
        connectionId: "fixture",
        provider: "fixture",
        displayName: "Ordinary",
        description: "fixture",
        imageCapabilities: {
          supportsEditMask: false,
          backgrounds: ["opaque"],
          outputFormats: ["png"],
          qualities: [],
          resolutions: ["2k"],
          inputModes: ["text-to-image", "image-to-image"],
          maxInputImages: 14,
          maxOutputs: 1,
        },
      },
    ],
    midjourneyConnections: [connection],
  });
  selectNode("image");
  expect(screen.getByDisplayValue("a quiet garden")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "选择图像模型" }));
  expect(
    document.querySelectorAll(
      '[data-slot="model-select-item"][aria-label="Midjourney"]',
    ),
  ).toHaveLength(1);
  expect(
    document.querySelector(
      '[data-slot="model-select-item"][aria-label="Midjourney"] .lucide-sparkles',
    ),
  ).toBeInTheDocument();
  fireEvent.click(
    document.querySelector(
      '[data-slot="model-select-item"][aria-label="Midjourney"]',
    ) as HTMLElement,
  );
  const composer = document.querySelector("[data-mj-composer]") as HTMLElement;
  expect(composer).toBeInTheDocument();
  expect(composer.style.transform).toBe("translateX(-50%)");
  expect(composer.style.maxHeight).toBe("");
  expect(composer.parentElement).toHaveClass("overflow-hidden");
  expect(composer.parentElement).toHaveClass("z-[25]");
  expect(
    flow.props.nodes?.find((node) => node.id === "image")?.data,
  ).toMatchObject({
    model: "midjourney",
    prompt: "a quiet garden",
    imageSettingsByModel: {
      ordinary: { resolution: "2k", aspectRatio: "4:3" },
    },
  });
  expect(flow.props.edges).toHaveLength(2);
  expect(flow.props.edges).toContainEqual(
    expect.objectContaining({
      id: "text-edge",
      sourceHandle: "text",
      targetHandle: "image",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "选择图像模型" }));
  fireEvent.click(await screen.findByRole("button", { name: "Ordinary" }));
  expect(
    flow.props.nodes?.find((node) => node.id === "image")?.data,
  ).toMatchObject({
    model: "ordinary",
    prompt: "a quiet garden",
    mjParams: { version: "v8.2", connectionId: "mj-a" },
    resolution: "2k",
    aspectRatio: "4:3",
  });
  fireEvent.click(screen.getByRole("button", { name: "选择图像模型" }));
  fireEvent.click(
    document.querySelector(
      '[data-slot="model-select-item"][aria-label="Midjourney"]',
    ) as HTMLElement,
  );
  fireEvent.click(screen.getByRole("button", { name: "Midjourney 图像设置" }));
  fireEvent.click(screen.getByRole("button", { name: "高级设置" }));
  expect(screen.getByText("风格化程度")).toBeInTheDocument();
  expect(screen.getByText("多样性")).toBeInTheDocument();
  expect(screen.getByText("怪异度")).toBeInTheDocument();
  expect(screen.getByText("更多参数")).toBeInTheDocument();
  expect(
    document.querySelectorAll(
      "[data-mj-advanced] > .space-y-3 input[type=range]",
    ),
  ).toHaveLength(3);
  expect(
    screen.getByRole("textbox", { name: "风格化程度当前值" }),
  ).toHaveAttribute("translate", "no");
  expect(
    document.querySelector("[data-mj-advanced] [role=tablist]"),
  ).toBeNull();
  expect(document.body.textContent).not.toContain("AutoLink");
  expect(document.body.textContent).not.toContain("中译英");
});

it("navigates the two settings pages, edits advanced values, and resets without losing primary settings", async () => {
  show(
    imageCanvas({
      model: "midjourney:v7",
      prompt: "quiet garden",
      mjParams: {
        version: "v7",
        connectionId: connection.connectionId,
        aspectRatio: "4:3",
        speedMode: "relax",
        quality: "2",
        stylize: 300,
        raw: false,
        seed: 88,
        srefItems: [{ kind: "code", value: "12345" }],
      },
    }),
    [],
    { midjourneyConnections: [connection] },
  );
  selectNode("image");
  const trigger = screen.getByRole("button", { name: "Midjourney 图像设置" });
  expect(
    document.querySelector("[data-mj-composer] button[aria-label='高级设置']"),
  ).toBeNull();
  fireEvent.click(trigger);
  expect(
    await screen.findByRole("dialog", { name: "图片设置" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /高级设置/ }));
  const back = screen.getByRole("button", { name: "返回图片设置" });
  expect(document.activeElement).toBe(back);
  expect(screen.getByRole("dialog", { name: "高级设置" })).toBeInTheDocument();
  expect(
    document.querySelector('[data-mj-reference-row="image"]'),
  ).toBeInTheDocument();
  expect(
    document.querySelector('[data-mj-reference-row="style"]'),
  ).toHaveTextContent("1/4");
  expect(
    document.querySelector('[data-mj-reference-row="consistency"]'),
  ).toHaveTextContent("0/1");
  const sliderGroup = document.querySelector(
    "[data-mj-advanced] > .space-y-3",
  ) as HTMLElement;
  expect(
    [
      ...sliderGroup.querySelectorAll<HTMLInputElement>('input[type="range"]'),
    ].map((input) => input.getAttribute("aria-label")),
  ).toEqual(["风格化程度", "怪异度", "多样性"]);
  expect(
    document.querySelector("[data-mj-more-parameters]")?.hasAttribute("open"),
  ).toBe(false);
  const help = screen.getByRole("button", { name: "风格化程度说明" });
  expect(
    document.getElementById(help.getAttribute("aria-describedby") ?? ""),
  ).toHaveAttribute("role", "tooltip");
  const profile = screen.getByRole("textbox", { name: "个性化风格 P 码" });
  expect(profile).toHaveAttribute("placeholder", "请输入你的P值");
  const stylize = screen.getByRole("slider", { name: "风格化程度" });
  fireEvent.change(stylize, { target: { value: "350" } });
  fireEvent.change(screen.getByRole("slider", { name: "怪异度" }), {
    target: { value: "300" },
  });
  fireEvent.change(screen.getByRole("slider", { name: "多样性" }), {
    target: { value: "25" },
  });
  fireEvent.change(profile, { target: { value: " profile_2026 " } });
  fireEvent.blur(profile);
  expect(liveImage()?.mjParams).toMatchObject({
    stylize: 350,
    weird: 300,
    chaos: 25,
    personalize: true,
    personalizeCode: "profile_2026",
  });
  expect(
    trigger.querySelector("[data-mj-settings-active]"),
  ).toBeInTheDocument();
  fireEvent.change(profile, { target: { value: "" } });
  fireEvent.blur(profile);
  expect(liveImage()?.mjParams).toMatchObject({
    personalize: false,
    personalizeCode: undefined,
  });
  const more = document.querySelector(
    "[data-mj-more-parameters]",
  ) as HTMLDetailsElement;
  fireEvent.click(more.querySelector("summary") as HTMLElement);
  expect(
    await screen.findByRole("switch", { name: "原始模式 --raw" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("textbox", { name: "添加风格码或 URL" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("textbox", { name: "垫图权重 --iw当前值" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "重置" }));
  expect(screen.getByRole("textbox", { name: "风格化程度当前值" })).toHaveValue(
    "100",
  );
  expect(screen.getByRole("textbox", { name: "怪异度当前值" })).toHaveValue(
    "0",
  );
  expect(screen.getByRole("textbox", { name: "多样性当前值" })).toHaveValue(
    "0",
  );
  expect(liveImage()?.mjParams).toMatchObject({
    connectionId: connection.connectionId,
    version: "v7",
    aspectRatio: "4:3",
    speedMode: "relax",
    quality: "2",
    srefItems: [],
    consistencyRefs: [],
    stylize: undefined,
    seed: undefined,
    personalize: undefined,
  });
  fireEvent.click(back);
  expect(
    await screen.findByRole("dialog", { name: "图片设置" }),
  ).toBeInTheDocument();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /高级设置/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "关闭图像设置" }));
  fireEvent.click(trigger);
  expect(
    await screen.findByRole("dialog", { name: "图片设置" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "参考图分配" })).toBeNull();
});

it("edits capsule slider values with validation, keyboard steps, and range synchronization", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const slider = (value: number) => (
    <MidjourneyCapsuleSlider
      label="测试滑块"
      min={0}
      max={1000}
      value={value}
      onChange={onChange}
    />
  );
  const { rerender } = render(slider(100));
  const textbox = () => screen.getByRole("textbox", { name: "测试滑块当前值" });
  const enter = async (value: string) => {
    await user.click(textbox());
    await user.clear(textbox());
    await user.type(textbox(), value);
    await user.keyboard("{Enter}");
  };

  await enter("250");
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenLastCalledWith(250);
  rerender(slider(250));

  await user.click(textbox());
  await user.clear(textbox());
  await user.type(textbox(), "300");
  fireEvent.blur(textbox());
  expect(onChange).toHaveBeenLastCalledWith(300);
  rerender(slider(300));

  await enter("2000");
  expect(onChange).toHaveBeenLastCalledWith(1000);
  rerender(slider(1000));
  await enter("-10");
  expect(onChange).toHaveBeenLastCalledWith(0);
  rerender(slider(0));

  const callsBeforeInvalid = onChange.mock.calls.length;
  await user.click(textbox());
  await user.clear(textbox());
  fireEvent.blur(textbox());
  expect(textbox()).toHaveValue("0");
  await user.click(textbox());
  await user.clear(textbox());
  await user.type(textbox(), "abc");
  fireEvent.blur(textbox());
  expect(textbox()).toHaveValue("0");
  expect(onChange).toHaveBeenCalledTimes(callsBeforeInvalid);

  rerender(slider(250));
  onChange.mockClear();
  await user.click(textbox());
  await user.keyboard(
    "{ArrowUp}{Shift>}{ArrowUp}{/Shift}{ArrowDown}{Shift>}{ArrowDown}{/Shift}",
  );
  expect(onChange.mock.calls.slice(-4).map(([value]) => value)).toEqual([
    251, 261, 260, 250,
  ]);
  rerender(slider(1000));
  await user.click(textbox());
  await user.keyboard("{ArrowUp}");
  expect(onChange).toHaveBeenCalledTimes(4);
  rerender(slider(0));
  await user.click(textbox());
  await user.keyboard("{ArrowDown}");
  expect(onChange).toHaveBeenCalledTimes(4);

  rerender(
    <MidjourneyCapsuleSlider
      label="测试滑块"
      min={0}
      max={3}
      value={1.25}
      onChange={onChange}
    />,
  );
  expect(screen.getByRole("slider", { name: "测试滑块" })).toHaveAttribute(
    "step",
    "0.01",
  );
  expect(textbox()).toHaveValue("1.25");
  const beforeNoopBlur = onChange.mock.calls.length;
  await user.click(textbox());
  fireEvent.blur(textbox());
  expect(onChange).toHaveBeenCalledTimes(beforeNoopBlur);
  await user.click(textbox());
  await user.keyboard("{ArrowUp}");
  expect(onChange).toHaveBeenLastCalledWith(2.25);
  fireEvent.change(screen.getByRole("slider", { name: "测试滑块" }), {
    target: { value: "1.36" },
  });
  expect(textbox()).toHaveValue("1.36");
  expect(onChange).toHaveBeenLastCalledWith(1.36);
  rerender(
    <MidjourneyCapsuleSlider
      label="测试滑块"
      min={0}
      max={3}
      value={2.5}
      onChange={onChange}
    />,
  );
  expect(textbox()).toHaveValue("2.5");
  expect(screen.getByRole("slider", { name: "测试滑块" })).toHaveValue("2.5");
});

it("cancels a numeric edit on Escape without closing the settings popover", async () => {
  const user = userEvent.setup();
  show(
    imageCanvas({ model: "midjourney:v7", mjParams: { version: "v7" } }),
    [],
    {
      midjourneyConnections: [connection],
    },
  );
  selectNode("image");
  await user.click(screen.getByRole("button", { name: "Midjourney 图像设置" }));
  await user.click(await screen.findByRole("button", { name: /高级设置/ }));
  const dialog = screen.getByRole("dialog", { name: "高级设置" });
  const stylize = within(dialog).getByRole("textbox", {
    name: "风格化程度当前值",
  });
  await user.click(stylize);
  await user.clear(stylize);
  await user.type(stylize, "500");
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "高级设置" })).toBe(dialog);
  expect(stylize).toHaveValue("100");
  expect(liveImage()?.mjParams?.stylize).toBeUndefined();
});

it("uses the hard MJ image-edge ceiling without mutating connected edges", async () => {
  const edges = Array.from({ length: 6 }, (_, index) => ({
    id: `image-${index}`,
    source: `input-${index}`,
    sourceHandle: "image",
    target: "image",
    targetHandle: "image",
  }));
  const nodes = [
    ...Array.from({ length: 6 }, (_, index) => ({
      id: `input-${index}`,
      type: "image-input",
      position: { x: 0, y: index * 260 },
      width: 220,
      height: 220,
      data: {
        label: `input ${index}`,
        assetId: `asset-${index}`,
        mimeType: "image/png",
      },
    })),
    {
      id: "image",
      type: "image-generator",
      position: { x: 500, y: 0 },
      width: 320,
      height: 220,
      data: { label: "image", prompt: "too many refs" },
    },
  ];
  show(workflowCanvasFixture({}, { nodes, edges }), [], {
    midjourneyConnections: [connection],
  });
  selectNode("image");
  fireEvent.click(screen.getByRole("button", { name: "选择图像模型" }));
  fireEvent.click(
    document.querySelector(
      '[data-slot="model-select-item"][aria-label="Midjourney"]',
    ) as HTMLElement,
  );
  expect(screen.getByText(/当前已分配 6 张/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "生成图片" })).toBeDisabled();
  expect(flow.props.edges).toHaveLength(6);
  expect(
    mjParamsSchema.parse({ version: "v6.1", stylize: 250, seed: 42 }).seed,
  ).toBe(42);
});

it("does not add a second MJ editor while a new run is pending", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() => new Promise(() => {})),
  );
  show(
    workflowCanvasFixture(
      {},
      {
        nodes: [
          {
            id: "mj",
            type: "image-generator",
            position: { x: 100, y: 80 },
            width: 320,
            height: 220,
            data: {
              label: "MJ",
              status: "running",
              model: "midjourney:v7",
              mjParams: mjParamsSchema.parse({
                connectionId: connection.connectionId,
              }),
              mjResult: {
                taskId: "previous",
                connectionId: connection.connectionId,
                speedMode: "default",
                action: "IMAGINE",
                resultKind: "grid",
                finalPrompt: "old",
                buttons: [{ customId: "U1", label: "U1", emoji: "" }],
              },
              originJobId: "previous",
            },
          },
        ],
        edges: [],
      },
    ),
    [],
    { midjourneyConnections: [connection] },
  );
  selectNode("mj");
  expect(document.querySelector("[data-mj-action-bar]")).toBeNull();
  expect(document.querySelector("[data-mj-composer]")).toBeInTheDocument();
});

it("keeps advanced values dormant across version changes and counts no defaults", () => {
  const params = mjParamsSchema.parse({
    version: "v7",
    stylize: 100,
    chaos: 0,
    weird: 0,
    iw: 1,
    sw: 0,
    seed: 55,
    exp: 30,
    consistencyRefs: [{ kind: "asset", value: "asset-1" }],
  });
  expect(countActiveMidjourneyAdvancedParams(params)).toBe(3);
  const legacy = applyMidjourneyVersionPatch(params, "v5.2");
  expect(legacy).toMatchObject({
    version: "v5.2",
    seed: 55,
    exp: 30,
    consistencyRefs: [{ value: "asset-1" }],
  });
});

it("deduplicates final image refs, filters assigned assets, trims P values, and resets only advanced settings", () => {
  const params = mjParamsSchema.parse({
    version: "v7",
    connectionId: connection.connectionId,
    aspectRatio: "4:3",
    speedMode: "fast",
    quality: "2",
    imageRefs: ["asset-a", "stored-a", "stored-a"],
    srefItems: [{ kind: "asset", value: "asset-a" }],
    consistencyRefs: [{ kind: "asset", value: "asset-b" }],
    personalize: false,
    personalizeCode: "profile_code",
    seed: 123,
  });
  expect(
    midjourneyImageRefs(params, [
      { assetId: "asset-a" },
      { assetId: "asset-b" },
    ]),
  ).toEqual(["stored-a"]);
  expect(midjourneySubmissionParams(params)).toMatchObject({
    personalize: true,
    personalizeCode: "profile_code",
    imageRefs: ["asset-a", "stored-a"],
  });
  expect(resetMidjourneyAdvancedParams(params)).toMatchObject({
    connectionId: connection.connectionId,
    version: "v7",
    aspectRatio: "4:3",
    speedMode: "fast",
    quality: "2",
    imageRefs: ["asset-a", "stored-a", "stored-a"],
    srefItems: [],
    consistencyRefs: [],
    personalize: undefined,
    personalizeCode: undefined,
    seed: undefined,
  });
});

it("keeps primary custom versions out of both advanced parameter counts", () => {
  const params = mjParamsSchema.parse({
    version: "custom",
    customVersion: "8.2",
  });
  expect(countActiveMidjourneyAdvancedParams(params)).toBe(0);
  expect(countSecondaryMidjourneyAdvancedParams(params)).toBe(0);
  expect(countActiveMidjourneyAdvancedParams({ ...params, seed: 12 })).toBe(1);
  expect(countSecondaryMidjourneyAdvancedParams({ ...params, seed: 12 })).toBe(
    1,
  );
});

it("edits custom versions as drafts and commits only valid blur or Enter values", async () => {
  const user = userEvent.setup();
  function Harness({ customVersion = "8.2" }: { customVersion?: string }) {
    const [params, setParams] = useState(
      mjParamsSchema.parse({ version: "custom", customVersion }),
    );
    return (
      <>
        <button
          type="button"
          onClick={() =>
            setParams((current) => ({ ...current, customVersion }))
          }
        >
          外部更新版本
        </button>
        <MidjourneyImageSettingsPopover
          params={params}
          prompt="garden"
          incomingReferences={[]}
          change={(patch) =>
            setParams((current) =>
              mjParamsSchema.parse({ ...current, ...patch }),
            )
          }
        />
      </>
    );
  }
  const view = render(<Harness />);
  const settings = screen.getByRole("button", { name: "Midjourney 图像设置" });
  await user.click(settings);
  const input = screen.getByRole("textbox", { name: "customVersion" });
  await user.click(input);
  await user.keyboard("{End}{Backspace}");
  expect(input).toHaveValue("8.");
  expect(settings).toHaveTextContent("自定义 8.2");
  await user.type(input, "1");
  expect(input).toHaveValue("8.1");
  await user.tab();
  expect(settings).toHaveTextContent("自定义 8.1");
  await user.clear(input);
  for (const character of "niji 7") await user.type(input, character);
  expect(input).toHaveValue("niji 7");
  expect(settings).toHaveTextContent("自定义 8.1");
  await user.keyboard("{Enter}");
  expect(settings).toHaveTextContent("自定义 niji 7");
  await user.clear(input);
  await user.tab();
  expect(input).toHaveValue("niji 7");
  await user.clear(input);
  await user.type(input, "invalid{Enter}");
  expect(input).toHaveValue("niji 7");
  await user.clear(input);
  await user.type(input, "8.{Escape}");
  expect(input).toHaveValue("niji 7");
  expect(screen.getByRole("dialog", { name: "图片设置" })).toBeInTheDocument();
  expect(
    settings.parentElement?.querySelector("[data-mj-settings-active]"),
  ).toBeNull();
  view.rerender(<Harness customVersion="6.1" />);
  await user.click(screen.getByRole("button", { name: "外部更新版本" }));
  await user.click(settings);
  expect(screen.getByRole("textbox", { name: "customVersion" })).toHaveValue(
    "6.1",
  );
});

it.each([
  ["midjourney:v6.1", undefined, "v6.1"],
  ["midjourney", undefined, "v8.2"],
  ["midjourney:v6.1", "v8.1", "v8.1"],
  ["midjourney", "v6.1", "v6.1"],
] as const)(
  "executes an unmounted %s node with explicit version %s as %s",
  async (model, explicitVersion, expectedVersion) => {
    const { useNodeExecution } = await import(
      "@/components/workflow/hooks/use-node-execution"
    );
    const { useWorkflowGraph } = await import(
      "@/components/workflow/hooks/use-workflow-graph"
    );
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(String(init.body));
        return Response.json({
          job: { id: savedDownloadId, status: "queued" },
        });
      }),
    );
    const canvas = imageCanvas({
      model,
      mjParams: {
        connectionId: connection.connectionId,
        ...(explicitVersion ? { version: explicitVersion } : {}),
      },
    });
    const { result } = renderHook(() => {
      const graph = useWorkflowGraph(canvas);
      return useNodeExecution(
        {
          canvas,
          accessToken: "fixture",
          projectName: "Fixture",
          imageModels: [],
          midjourneyConnections: [connection],
        },
        graph,
        async () => {},
        undefined,
      );
    });
    await act(() => result.current("image"));
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0] ?? "{}").params.version).toBe(expectedVersion);
    expect(canvas.content.nodes[0]?.data.mjParams).toEqual({
      connectionId: connection.connectionId,
      ...(explicitVersion ? { version: explicitVersion } : {}),
    });
  },
);

it("uses real drag and keyboard menu actions to reassign references without deleting graph inputs", async () => {
  const incomingReferences = [
    { key: "edge:a", assetId: "asset-a", label: "画布 A", imageUrl: "/a.png" },
    { key: "edge:b", assetId: "asset-b", label: "画布 B", imageUrl: "/b.png" },
  ];
  function Harness() {
    const [params, setParams] = useState(
      mjParamsSchema.parse({ version: "v7" }),
    );
    return (
      <MidjourneyReferences
        params={params}
        incomingReferences={incomingReferences}
        change={(patch) =>
          setParams((current) => mjParamsSchema.parse({ ...current, ...patch }))
        }
      />
    );
  }
  render(<Harness />);
  expect(
    screen.getByText("连接画布图片后，拖动缩略图来分配参考用途。"),
  ).toBeInTheDocument();
  expect(screen.getByText("2/4")).toBeInTheDocument();
  expect(screen.getByText("0/4")).toBeInTheDocument();
  expect(screen.getByText("0/1")).toBeInTheDocument();
  const thumbnail = screen.getByRole("button", {
    name: "图片提示中的画布 A选项",
  });
  const styleRow = document.querySelector(
    '[data-mj-reference-row="style"]',
  ) as HTMLElement;
  const transfer = {
    effectAllowed: "move",
    setData: vi.fn(),
    getData: vi.fn(() => "asset-a"),
  };
  fireEvent.dragStart(thumbnail, { dataTransfer: transfer });
  const dropSlot = document.querySelector(
    '[data-mj-drop-slot="style"]',
  ) as HTMLElement;
  expect(dropSlot).toBeInTheDocument();
  expect(dropSlot).toHaveTextContent("拖放到此处以分配参考用途");
  fireEvent.dragOver(styleRow, { dataTransfer: transfer });
  const nextRow = document.querySelector(
    '[data-mj-reference-row="consistency"]',
  ) as HTMLElement;
  fireEvent.dragOver(nextRow, { dataTransfer: transfer });
  fireEvent.dragLeave(styleRow);
  expect(nextRow.querySelector("[data-mj-drop-slot]")).toHaveAttribute(
    "data-drop-active",
    "true",
  );
  fireEvent.dragOver(styleRow, { dataTransfer: transfer });
  expect(styleRow).not.toHaveAttribute("data-drop-active");
  expect(dropSlot).toHaveAttribute("data-drop-active", "true");
  expect(dropSlot).toHaveClass("border-foreground/55", "bg-foreground/10");
  expect(styleRow.querySelector(".select-none")).not.toHaveClass(
    "bg-foreground/10",
    "border-foreground/55",
  );
  expect(styleRow.querySelector(".select-none")).not.toHaveTextContent(
    "拖放到此处以分配参考用途",
  );
  expect(dropSlot).toHaveTextContent("拖放到此处以分配参考用途");
  fireEvent.drop(styleRow, { dataTransfer: transfer });
  expect(within(styleRow).getByText("1/4")).toBeInTheDocument();
  expect(
    within(
      document.querySelector('[data-mj-reference-row="image"]') as HTMLElement,
    ).getByText("1/4"),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "风格参考中的画布 A选项" }),
  ).toBeInTheDocument();
  const cancelThumbnail = screen.getByRole("button", {
    name: "图片提示中的画布 B选项",
  });
  const consistencyRow = document.querySelector(
    '[data-mj-reference-row="consistency"]',
  ) as HTMLElement;
  fireEvent.dragStart(cancelThumbnail, { dataTransfer: transfer });
  expect(
    document.querySelector('[data-mj-drop-slot="consistency"]'),
  ).toBeInTheDocument();
  fireEvent.dragEnd(cancelThumbnail, { dataTransfer: transfer });
  expect(
    document.querySelector(
      '[data-mj-drop-slot="consistency"][data-drop-active="true"]',
    ),
  ).toBeNull();
  const styleThumbnail = screen.getByRole("button", {
    name: "风格参考中的画布 A选项",
  });
  styleThumbnail.focus();
  await userEvent.keyboard("{Enter}");
  expect(
    screen.getByRole("menuitem", { name: "取消分配（回落到图片提示）" }),
  ).toBeInTheDocument();
  await userEvent.keyboard("{Tab}{Enter}");
  expect(
    screen.getByRole("button", { name: "图片提示中的画布 A选项" }),
  ).toBeInTheDocument();
  expect(incomingReferences.map((item) => item.assetId)).toEqual([
    "asset-a",
    "asset-b",
  ]);
});

it("rejects a reference when an oref row is full and disables unsupported versions", () => {
  const reference = { key: "edge:a", assetId: "asset-a", label: "画布 A" };
  function Harness({ version }: { version: "v7" | "v5.2" }) {
    const [params, setParams] = useState(
      mjParamsSchema.parse({
        version,
        consistencyRefs:
          version === "v7"
            ? [{ kind: "asset", value: "already-assigned" }]
            : [],
      }),
    );
    return (
      <MidjourneyReferences
        params={params}
        incomingReferences={[reference]}
        change={(patch) =>
          setParams((current) => mjParamsSchema.parse({ ...current, ...patch }))
        }
      />
    );
  }
  render(<Harness version="v7" />);
  const image = screen.getByRole("button", { name: "图片提示中的画布 A选项" });
  const consistency = document.querySelector(
    '[data-mj-reference-row="consistency"]',
  ) as HTMLElement;
  const transfer = {
    effectAllowed: "move",
    setData: vi.fn(),
    getData: vi.fn(() => "asset-a"),
  };
  fireEvent.dragStart(image, { dataTransfer: transfer });
  fireEvent.drop(consistency, { dataTransfer: transfer });
  expect(screen.getByRole("alert")).toHaveTextContent("最多支持 1 项");
  cleanup();
  render(<Harness version="v5.2" />);
  fireEvent.dragStart(
    screen.getByRole("button", { name: "图片提示中的画布 A选项" }),
    { dataTransfer: transfer },
  );
  const unsupportedRow = document.querySelector(
    '[data-mj-reference-row="consistency"]',
  );
  expect(unsupportedRow).toHaveAttribute("aria-disabled", "true");
  expect(
    document.querySelector('[data-mj-drop-slot="consistency"]'),
  ).toBeNull();
  expect(
    screen.getByText("当前版本不支持主体或角色参考。"),
  ).toBeInTheDocument();
  expect(screen.getByText("0/0")).toBeInTheDocument();
});

it("keeps manual style codes, random values and HTTPS references editable in More parameters", async () => {
  function Harness() {
    const [params, setParams] = useState(
      mjParamsSchema.parse({
        version: "v6.1",
        srefItems: [
          { kind: "code", value: "12345" },
          { kind: "url", value: "https://images.example/style.png" },
        ],
        consistencyRefs: [
          { kind: "url", value: "https://images.example/character.png" },
        ],
      }),
    );
    return (
      <MidjourneyReferences
        params={params}
        incomingReferences={[]}
        change={(patch) =>
          setParams((current) => mjParamsSchema.parse({ ...current, ...patch }))
        }
        manualOnly
      />
    );
  }
  render(<Harness />);
  expect(screen.getByText("12345")).toBeInTheDocument();
  expect(
    screen.getByText("https://images.example/style.png"),
  ).toBeInTheDocument();
  expect(
    screen.getByText("https://images.example/character.png"),
  ).toBeInTheDocument();
  const styleInput = screen.getByRole("textbox", {
    name: "添加风格码或 URL",
  });
  fireEvent.change(styleInput, { target: { value: "random" } });
  fireEvent.keyDown(styleInput, { key: "Enter" });
  expect(await screen.findByText("random")).toBeInTheDocument();
  fireEvent.change(styleInput, {
    target: { value: "http://images.example/unsafe.png" },
  });
  fireEvent.click(
    within(screen.getByRole("group", { name: "风格码 / URL" })).getByRole(
      "button",
      { name: "添加" },
    ),
  );
  expect(screen.getByRole("alert")).toHaveTextContent("HTTPS URL");
  const roleInput = screen.getByRole("textbox", {
    name: "添加主体或角色参考 URL",
  });
  fireEvent.change(roleInput, {
    target: { value: "https://images.example/new-character.png" },
  });
  fireEvent.keyDown(roleInput, { key: "Enter" });
  expect(
    await screen.findByText("https://images.example/new-character.png"),
  ).toBeInTheDocument();
});

it("shows the model-footer connection switch when multiple MJ connections are enabled", () => {
  const second = {
    connectionId: "mj-b",
    displayName: "MJ Beta",
    defaultSpeedMode: "relax" as const,
  };
  show(
    imageCanvas({
      model: "midjourney:v7",
      mjParams: {
        ...mjParamsSchema.parse({}),
        connectionId: connection.connectionId,
      },
    }),
    [],
    { midjourneyConnections: [connection, second] },
  );
  selectNode("image");
  fireEvent.click(screen.getByRole("button", { name: "选择图像模型" }));
  expect(screen.getByText("Midjourney 连接")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "MJ Beta" })).toBeInTheDocument();
});

it("uses one shared input before and after switching to Midjourney V8", async () => {
  const detail = imageCanvas();
  detail.content.nodes.push({
    id: "text",
    type: "text",
    position: { x: 0, y: 0 },
    data: { label: "Text", text: "A garden" },
  });
  show(detail, [], { midjourneyConnections: [connection] });
  selectNode("image");
  const target = screen.getByRole("region", { name: "image" });
  const inputs = () =>
    [...target.querySelectorAll('[data-handlepos="left"]')].map((port) =>
      port.getAttribute("data-handleid"),
    );
  expect(inputs()).toEqual(["image"]);
  act(() =>
    flow.props.onConnect?.({
      source: "text",
      sourceHandle: "text",
      target: "image",
      targetHandle: "image",
    }),
  );
  expect(flow.props.edges).toEqual([
    expect.objectContaining({ sourceHandle: "text", targetHandle: "image" }),
  ]);
  fireEvent.click(screen.getByRole("button", { name: "选择图像模型" }));
  fireEvent.click(
    document.querySelector(
      '[data-slot="model-select-item"][aria-label="Midjourney"]',
    ) as HTMLElement,
  );
  expect(inputs()).toEqual(["image"]);
  const composer = document.querySelector("[data-mj-composer]");
  expect(composer).toHaveClass(
    "w-[450px]",
    "rounded-xl",
    "p-2",
    "overflow-visible",
  );
  const settings = screen.getByRole("button", { name: "Midjourney 图像设置" });
  expect(settings).toHaveTextContent("Midjourney V8.2 · 1:1 · 默认");
  expect(settings.parentElement?.firstElementChild).toBe(settings);
  expect(
    [
      ...(settings.parentElement?.lastElementChild?.querySelectorAll(
        "button",
      ) ?? []),
    ].map((b) => b.getAttribute("aria-label")),
  ).toEqual(["选择图像模型", "生成图片"]);
  fireEvent.click(settings);
  expect(await screen.findByRole("dialog", { name: "图片设置" })).toHaveClass(
    "pointer-events-auto",
  );
  fireEvent.click(screen.getByRole("button", { name: "模型版本" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Midjourney V8" }));
  expect(settings).toHaveTextContent("Midjourney V8 · 1:1 · 默认");
  expect(screen.getByRole("dialog", { name: "图片设置" })).toBeInTheDocument();
  const speed = screen.getByRole("group", { name: "MJ 速度" });
  const quality = screen.getByRole("group", { name: "MJ 画质" });
  for (const [group, count] of [
    [speed, 4],
    [quality, 5],
  ] as const) {
    expect(within(group).getAllByRole("button")).toHaveLength(count);
    expect(
      group.querySelector('[data-slot="selection-plate"]'),
    ).toBeInTheDocument();
  }
  fireEvent.click(screen.getByRole("button", { name: "模型版本" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Midjourney V8.2" }));
  expect(settings).toHaveTextContent("Midjourney V8.2 · 1:1 · 默认");
  fireEvent.click(screen.getByRole("button", { name: "模型版本" }));
  expect(
    screen.getByRole("menuitem", { name: "Midjourney V8.1" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("menuitem", { name: "Niji 7" })).toBeInTheDocument();
  expect(
    screen.getByRole("menuitem", { name: "自定义版本" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("menuitem", { name: "自定义版本" }));
  expect(
    screen.getByRole("textbox", { name: "customVersion" }),
  ).toHaveAttribute("placeholder", "8.2 或 niji 7");
  fireEvent.change(screen.getByRole("textbox", { name: "customVersion" }), {
    target: { value: "8.2" },
  });
  expect(settings).toHaveTextContent("自定义 8.2 · 1:1 · 默认");
  fireEvent.click(screen.getByRole("button", { name: "模型版本" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Midjourney V6.1" }));
  expect(screen.getByRole("group", { name: "MJ 画质" })).toHaveTextContent(
    "0.5",
  );
  expect(screen.getByRole("group", { name: "MJ 画质" })).not.toHaveTextContent(
    "4",
  );
  fireEvent.click(screen.getByRole("button", { name: "高级设置" }));
  expect(screen.getByText("角色参考")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "返回图片设置" }));
  fireEvent.click(screen.getByRole("button", { name: "模型版本" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Midjourney V8.2" }));
  fireEvent.click(screen.getByRole("button", { name: "高级设置" }));
  expect(screen.getByText("Omni 主体参考")).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "customVersion" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "返回图片设置" }));
  fireEvent.click(screen.getByRole("button", { name: "16:9" }));
  fireEvent.click(
    within(screen.getByRole("group", { name: "MJ 速度" })).getByRole("button", {
      name: "Fast",
    }),
  );
  fireEvent.click(
    within(screen.getByRole("group", { name: "MJ 画质" })).getByRole("button", {
      name: "2",
    }),
  );
  expect(settings).toHaveTextContent("Midjourney V8.2 · 16:9 · Fast · 2x");
});

it("lets a saved node explicitly replace its unavailable connection with the only active one", async () => {
  show(
    imageCanvas({
      model: "midjourney:v7",
      mjParams: { version: "v7", connectionId: "retired", aspectRatio: "4:3" },
    }),
    [],
    { midjourneyConnections: [connection] },
  );
  selectNode("image");
  const data = () =>
    flow.props.nodes?.find((node) => node.id === "image")?.data;
  expect(data()?.mjParams).toMatchObject({
    connectionId: "retired",
    aspectRatio: "4:3",
  });
  fireEvent.click(screen.getByRole("button", { name: "选择图像模型" }));
  fireEvent.click(await screen.findByRole("button", { name: "MJ Alpha" }));
  expect(data()?.mjParams).toMatchObject({
    connectionId: "mj-a",
    aspectRatio: "4:3",
  });
});

it("keeps a legacy v6.1 model version when explicit MJ params are absent", () => {
  show(imageCanvas({ model: "midjourney:v6.1" }), [], {
    midjourneyConnections: [connection],
  });
  selectNode("image");
  expect(
    screen.getByRole("button", { name: "Midjourney 图像设置" }),
  ).toHaveTextContent("Midjourney V6.1 · 1:1 · 默认");
  expect(liveImage()?.model).toBe("midjourney:v6.1");
  expect(liveImage()?.mjParams).toMatchObject({ version: "v6.1" });
  expect(
    screen.getByRole("button", { name: "选择图像模型" }),
  ).toHaveTextContent("Midjourney");
});

it("renders the selected historical MJ actions and Seed alongside an ordinary output", () => {
  const output = (id: string) => ({
    id,
    jobId: id,
    assetId: id,
    mimeType: "image/png",
    width: 24,
    height: 24,
    createdAt: "2026-01-01T00:00:00Z",
  });
  show(
    imageCanvas({
      status: "succeeded",
      originJobId: "ordinary",
      currentOutputId: "ordinary",
      outputs: [
        {
          ...output("older"),
          mjResult: {
            taskId: "historical",
            connectionId: connection.connectionId,
            speedMode: "fast",
            action: "IMAGINE",
            resultKind: "grid",
            finalPrompt: "historical",
            buttons: [{ customId: "U1", label: "U1", emoji: "" }],
            seed: 12345,
          },
        },
        output("ordinary"),
      ],
    }),
    [],
    { midjourneyConnections: [connection] },
  );
  selectNode("image");
  expect(screen.queryByRole("button", { name: "U1" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "选择第 1 个生成结果" }));
  expect(screen.getByRole("button", { name: "U1" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Seed" }));
  expect(screen.getByRole("button", { name: "复制 Seed" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "选择第 2 个生成结果" }));
  expect(screen.queryByRole("button", { name: "U1" })).toBeNull();
});

it.each([true, false])(
  "submits normalized MJ prompt only when the connected image is ready (%s)",
  async (ready) => {
    const submit = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ message: "mock stopped after submission" }),
    });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
      url.includes("/api/midjourney/jobs/imagine")
        ? submit(init.body)
        : { ok: true, blob: async () => new Blob() },
    );
    const detail = imageCanvas({
      model: "midjourney:v7",
      prompt: "quiet\ngarden",
      mjParams: { connectionId: connection.connectionId },
    });
    detail.content.nodes.push({
      id: "reference",
      type: "image-input",
      position: { x: 0, y: 0 },
      data: {
        label: "Reference",
        ...(ready ? { assetId: "fixture-ref", mimeType: "image/png" } : {}),
      },
    });
    detail.content.edges.push({
      id: "reference-edge",
      source: "reference",
      target: "image",
      sourceHandle: "image",
      targetHandle: "image",
    });
    show(detail, [], { midjourneyConnections: [connection] });
    selectNode("image");
    fireEvent.click(screen.getByRole("button", { name: "生成图片" }));
    await waitFor(() =>
      expect(
        flow.props.nodes?.find((node) => node.id === "image")?.data.status,
      ).toBe("failed"),
    );
    if (ready) {
      expect(submit).toHaveBeenCalledOnce();
      expect(JSON.parse(submit.mock.calls[0]?.[0])).toMatchObject({
        prompt: "quiet garden",
        params: { imageRefs: ["fixture-ref"] },
      });
    } else {
      expect(submit).not.toHaveBeenCalled();
    }
  },
);

it("moves six connected image prompts through the UI to unlock generation and preserves destination limits", async () => {
  const submit = vi.fn(async (_body: BodyInit | null) =>
    Response.json(
      { message: "mock stopped after submission" },
      { status: 500 },
    ),
  );
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
    url.includes("/api/midjourney/jobs/imagine")
      ? submit(init.body ?? null)
      : { ok: true, blob: async () => new Blob() },
  );
  const detail = imageCanvas({
    model: "midjourney:v7",
    prompt: "grouped references",
    mjParams: {
      version: "v7",
      connectionId: connection.connectionId,
      imageRefs: ["asset-0", "asset-0", "asset-1"],
      srefItems: [],
      consistencyRefs: [],
    },
  });
  for (let index = 0; index < 6; index += 1) {
    detail.content.nodes.push({
      id: `input-${index}`,
      type: "image-input",
      position: { x: 0, y: index * 220 },
      data: {
        label: `input ${index}`,
        assetId: `asset-${index}`,
        mimeType: "image/png",
      },
    });
    detail.content.edges.push({
      id: `input-edge-${index}`,
      source: `input-${index}`,
      sourceHandle: "image",
      target: "image",
      targetHandle: "image",
    });
  }
  show(detail, [], { midjourneyConnections: [connection] });
  selectNode("image");
  expect(screen.getByRole("button", { name: "生成图片" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Midjourney 图像设置" }));
  fireEvent.click(screen.getByRole("button", { name: "高级设置" }));
  fireEvent.click(
    screen.getByRole("button", { name: "图片提示中的input 0选项" }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "移至风格参考" }));
  expect(liveImage()?.mjParams?.srefItems).toEqual([
    { kind: "asset", value: "asset-0" },
  ]);
  expect(screen.getByRole("button", { name: "生成图片" })).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", { name: "图片提示中的input 1选项" }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "移至Omni 主体参考" }));
  fireEvent.click(
    screen.getByRole("button", { name: "图片提示中的input 2选项" }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "移至Omni 主体参考" }));
  expect(screen.getByRole("alert")).toHaveTextContent("最多支持 1 项");
  fireEvent.click(
    screen.getByRole("button", { name: "风格参考中的input 0选项" }),
  );
  fireEvent.click(
    screen.getByRole("menuitem", { name: "取消分配（回落到图片提示）" }),
  );
  expect(screen.getByRole("alert")).toHaveTextContent("图片提示最多支持 4 张");
  fireEvent.click(screen.getByRole("button", { name: "关闭图像设置" }));
  expect(screen.getByRole("button", { name: "生成图片" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "生成图片" }));
  await waitFor(() => expect(submit).toHaveBeenCalledOnce());
  const body = JSON.parse(String(submit.mock.calls[0]?.[0]));
  expect(body.params.imageRefs).toEqual([
    "asset-2",
    "asset-3",
    "asset-4",
    "asset-5",
  ]);
  expect(body.params.srefItems).toEqual([{ kind: "asset", value: "asset-0" }]);
  expect(body.params.consistencyRefs).toEqual([
    { kind: "asset", value: "asset-1" },
  ]);
  expect(flow.props.edges).toHaveLength(6);
  await waitFor(() => expect(liveImage()?.status).toBe("failed"));
  fireEvent.click(screen.getByRole("button", { name: "Midjourney 图像设置" }));
  fireEvent.click(screen.getByRole("button", { name: /^高级设置/ }));
  for (const index of [2, 3, 4]) {
    fireEvent.click(
      screen.getByRole("button", { name: `图片提示中的input ${index}选项` }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "移至风格参考" }));
  }
  fireEvent.click(
    screen.getByRole("button", { name: "图片提示中的input 5选项" }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "移至风格参考" }));
  expect(
    screen.getByText("风格参考最多支持 4 项，当前已满。"),
  ).toBeInTheDocument();
  expect(liveImage()?.mjParams?.srefItems).toHaveLength(4);
  expect(flow.props.edges).toHaveLength(6);
});

function showActionResult(
  resultKind: "grid" | "single",
  receipts: Array<[string, string, string?]>,
  size?: { width: number; height: number },
) {
  show(
    imageCanvas(
      {
        ...recoveryData,
        status: "succeeded",
        currentOutputId: "result",
        outputs: [
          {
            id: "result",
            jobId: savedDownloadId,
            assetId: "asset",
            mimeType: "image/png",
            width: size?.width ?? 1024,
            height: size?.height ?? 768,
            mjResult: {
              taskId: "action-result",
              connectionId: connection.connectionId,
              speedMode: "fast",
              action: "IMAGINE",
              resultKind,
              finalPrompt: "a quiet garden",
              buttons: receipts.map(([customId, label, emoji = ""]) => ({
                customId,
                label,
                emoji,
              })),
            },
          },
        ],
      },
      size,
    ),
    [],
    { midjourneyConnections: [connection] },
  );
  selectNode("image");
}

it.each([
  ["grid", 0.5, 96, 240],
  ["grid", 0.62, 320, 220],
  ["grid", 1, 460, 345],
  ["grid", 1.5, 720, 300],
  ["single", 0.5, 96, 240],
  ["single", 1.5, 720, 300],
] as const)(
  "keeps the %s bar fixed at zoom %s on a %s × %s node",
  (kind, zoom, width, height) => {
    flow.zoom = zoom;
    showActionResult(
      kind,
      kind === "grid" ? [["V2", "V2"]] : [["vary", "Vary Subtle"]],
      { width, height },
    );
    const bar = document.querySelector<HTMLElement>("[data-mj-action-bar]");
    const center = (-260 + width / 2) * zoom;
    const bottom = (80 + height) * zoom;
    expect(bar).toHaveClass("w-[450px]");
    expect(bar).toHaveStyle({
      transform: "translateX(-50%)",
    });
    expect(Number.parseFloat(bar?.style.left ?? "")).toBeCloseTo(center);
    expect(Number.parseFloat(bar?.style.top ?? "")).toBeCloseTo(bottom + 8);
    if (kind === "grid") {
      fireEvent.pointerEnter(screen.getByRole("button", { name: "V2" }));
      const projection =
        document.querySelector("[data-mj-quadrant]")?.parentElement;
      const imageWidth = width * zoom;
      const imageHeight = height * zoom;
      expect(projection).toHaveClass("pointer-events-none");
      expect(Number.parseFloat(projection?.style.width ?? "")).toBeCloseTo(
        imageWidth,
      );
      expect(Number.parseFloat(projection?.style.left ?? "")).toBeCloseTo(
        center - imageWidth / 2,
      );
      expect(Number.parseFloat(projection?.style.top ?? "")).toBeCloseTo(
        bottom - (height * zoom + imageHeight) / 2,
      );
    }
  },
);

it("renders both complete rows and highlights all four quadrants until pointer leave or blur", async () => {
  const receipts = ["U", "V"].flatMap((kind) =>
    [4, 3, 2, 1].map((n): [string, string, string] => [
      kind + n,
      kind + n,
      "🟦",
    ]),
  );
  showActionResult("grid", receipts);
  const bar = document.querySelector("[data-mj-action-bar]");
  expect(bar).toHaveClass("w-[450px]");
  expect(bar?.textContent).not.toContain("🟦");
  const quadrant = () => document.querySelector("[data-mj-quadrant]");
  for (const [group, prefix] of [
    ["放大", "U"],
    ["变体", "V"],
  ] as const) {
    const buttons = within(
      screen.getByRole("group", { name: group }),
    ).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(
      [1, 2, 3, 4].map((n) => prefix + n),
    );
    buttons.forEach((button, index) => {
      const slot = String(index + 1);
      const expectHighlight = () => {
        expect(quadrant()).toHaveAttribute("data-mj-quadrant", slot);
        expect(quadrant()).toHaveTextContent(slot);
        expect(quadrant()?.parentElement).toHaveClass("pointer-events-none");
      };
      expect(button).toHaveStyle({ gridColumnStart: slot });
      fireEvent.pointerEnter(button);
      expectHighlight();
      fireEvent.pointerLeave(button);
      expect(quadrant()).toBeNull();
    });
  }
  const user = userEvent.setup();
  act(() => screen.getByRole("button", { name: "U1" }).focus());
  for (const kind of ["U", "V"]) {
    for (const slot of [1, 2, 3, 4]) {
      expect(screen.getByRole("button", { name: kind + slot })).toHaveFocus();
      expect(quadrant()).toHaveAttribute("data-mj-quadrant", String(slot));
      await user.tab();
    }
  }
  expect(quadrant()).toBeNull();
});

it("uses the default direct path and sends a changed prompt only for enabled remixable actions", async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: false,
    json: async () => ({ message: "isolation stopped submission" }),
  }));
  vi.stubGlobal("fetch", fetch);
  const submitted = () =>
    fetch.mock.calls
      .filter(([url]) => url.endsWith("/api/midjourney/jobs/action"))
      .map(([, init]) => JSON.parse(String(init?.body)));
  showActionResult("grid", [
    ["U1", "U1"],
    ["V1", "V1"],
    ["MJ::JOB::reroll::fixture", "", "🔄"],
    ["emoji-only", "", "🔄"],
  ]);
  const toggle = screen.getByRole("switch", { name: "改词" });
  const vary = screen.getByRole("button", { name: "V1" });
  const [reroll, emojiOnly] = screen.getAllByRole("button", { name: "重绘" });
  const upscale = screen.getByRole("button", { name: "U1" });
  if (!reroll || !emojiOnly) throw new Error("Missing reroll fixtures.");
  const mark = (button: HTMLElement) =>
    button.querySelector("[data-mj-remix-mark]");
  expect(screen.getAllByRole("switch")).toHaveLength(1);
  expect(mark(vary)).toBeNull();
  expect(mark(reroll)).toBeNull();
  expect(toggle).not.toBeChecked();
  fireEvent.click(vary);
  expect(vary).toBeDisabled();
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(vary).toBeEnabled());
  expect(submitted()).toHaveLength(1);
  expect(submitted()[0]).toMatchObject({ customId: "V1" });
  expect(submitted()[0]).not.toHaveProperty("remixPrompt");

  fireEvent.click(reroll);
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(reroll).toBeEnabled());
  expect(submitted()[1]).toMatchObject({
    customId: "MJ::JOB::reroll::fixture",
  });
  expect(submitted()[1]).not.toHaveProperty("remixPrompt");

  fireEvent.click(toggle);
  expect(toggle).toBeChecked();
  expect(mark(vary)).toBeInTheDocument();
  expect(mark(reroll)).toBeInTheDocument();
  expect(mark(upscale)).toBeNull();
  expect(mark(emojiOnly)).toBeNull();
  fireEvent.click(vary);
  let modal = within(await screen.findByRole("dialog", { name: "改词重绘" }));
  expect(modal.getByRole("textbox")).toHaveValue("a quiet garden");
  fireEvent.click(modal.getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(submitted()).toHaveLength(2);

  fireEvent.click(upscale);
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(vary).toBeEnabled());
  expect(submitted()[2]).toMatchObject({ customId: "U1" });
  expect(submitted()[2]).not.toHaveProperty("remixPrompt");
  fireEvent.click(emojiOnly);
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(emojiOnly).toBeEnabled());
  expect(submitted()[3]).toMatchObject({ customId: "emoji-only" });
  expect(submitted()[3]).not.toHaveProperty("remixPrompt");

  fireEvent.click(vary);
  modal = within(await screen.findByRole("dialog", { name: "改词重绘" }));
  fireEvent.change(modal.getByRole("textbox"), { target: { value: " " } });
  const confirm = modal.getByRole("button", { name: "确认改词重绘" });
  expect(confirm).toBeDisabled();
  fireEvent.change(modal.getByRole("textbox"), {
    target: { value: " misty garden " },
  });
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(submitted()[4]).toMatchObject({
      customId: "V1",
      remixPrompt: "misty garden",
    }),
  );

  await waitFor(() => expect(reroll).toBeEnabled());
  fireEvent.click(reroll);
  modal = within(await screen.findByRole("dialog", { name: "改词重绘" }));
  fireEvent.change(modal.getByRole("textbox"), {
    target: { value: "new garden" },
  });
  fireEvent.click(modal.getByRole("button", { name: "确认改词重绘" }));
  await waitFor(() =>
    expect(submitted()[5]).toMatchObject({
      customId: "MJ::JOB::reroll::fixture",
      remixPrompt: "new garden",
    }),
  );
});

it("groups single-image receipts and disables deferred and named unknown actions", () => {
  showActionResult("single", [
    ["Vary::Subtle", "Vary Subtle"],
    ["Vary::Strong", "Vary Strong"],
    ["Upscale::Creative", "Upscale Creative"],
    ["zoom15", "Zoom Out 1.5x"],
    ["zoom2", "Zoom Out 2x"],
    ["zoom-custom", "Custom Zoom"],
    ["pan-left", "", "⬅️"],
    ["pan-right", "", "➡️"],
    ["pan-up", "", "⬆️"],
    ["pan-down", "", "⬇️"],
    ["unknown", "🔮 Future action 👩🏽‍🎨"],
    ["nameless", "🎨"],
  ]);
  expect(
    screen
      .getAllByRole("group")
      .map((item) => item.querySelector("legend")?.textContent),
  ).toEqual(["微调", "缩放", "平移", "其他"]);
  expect(screen.getByRole("switch", { name: "改词" })).toBeInTheDocument();
  for (const label of ["柔和", "强烈", "创意"]) {
    expect(
      within(screen.getByRole("group", { name: "微调" })).getByRole("button", {
        name: label,
      }),
    ).toBeEnabled();
  }
  for (const [group, labels] of [
    ["缩放", ["1.5x", "2x", "自定义"]],
    ["平移", ["左", "右", "上", "下"]],
    ["其他", ["Future action", "其他动作"]],
  ] as const) {
    for (const label of labels) {
      expect(
        within(screen.getByRole("group", { name: group })).getByRole("button", {
          name: label,
        }),
      ).toBeDisabled();
    }
  }
  fireEvent.pointerEnter(screen.getByRole("button", { name: "柔和" }));
  expect(document.querySelector("[data-mj-quadrant]")).toBeNull();
});

it("hides Remix for emoji-only reroll and Upscale without creating empty groups", () => {
  showActionResult("single", [
    ["emoji-only", "", "🔄"],
    ["Upscale::Creative", "Upscale Creative"],
  ]);
  expect(screen.queryByRole("switch", { name: "改词" })).toBeNull();
  expect(screen.getByRole("button", { name: "重绘" })).toBeEnabled();
  expect(screen.getAllByRole("group")).toEqual([
    screen.getByRole("group", { name: "微调" }),
  ]);
});

it("preserves fetching, displaying, copying and filling the maximum Seed behind the tools row", async () => {
  const seed = 4294967295;
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: true,
    json: async () => ({ seed }),
  }));
  vi.stubGlobal("fetch", fetch);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  try {
    showActionResult("single", []);
    const tool = screen.getByRole("button", { name: "Seed" });
    expect(tool).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(tool);
    expect(await screen.findByText(String(seed))).toBeInTheDocument();
    expect(
      fetch.mock.calls.filter(([url]) => url.endsWith("/api/midjourney/seed")),
    ).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "复制 Seed" }));
    expect(writeText).toHaveBeenCalledWith(String(seed));
    fireEvent.click(screen.getByRole("button", { name: "回填到生成节点" }));
    expect(liveImage()?.mjParams).toMatchObject({ seed });
    fireEvent.click(tool);
    expect(screen.queryByText(String(seed))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "提示词" }));
    expect(screen.queryByRole("button", { name: "Seed" })).toBeNull();
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
  }
});
