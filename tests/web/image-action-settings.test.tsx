// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ImageToolsSection } from "@/components/image-tools-section";
import { ImageActionSettings } from "@/components/workflow/nodes/image-action-settings";
import { notifyModelDirectoryChanged } from "@/lib/model-directory-sync";
import type { ImageModelInfo } from "@/lib/server-api";
import type { Definition } from "@zora/addon-runninghub/workflow";
import type { WorkflowActionSource, WorkflowActions } from "@zora/shared";

vi.mock("@/providers/addons", async () => {
  const { providerPlugin } = await import("@zora/addon-runninghub/web");
  return { imageActionAdapters: [providerPlugin.imageActions] };
});

const imageModels: ImageModelInfo[] = [
  {
    id: "relay/images:gpt-image-2.6-flare",
    displayName: "Flare",
    providerId: "relay",
    connectionId: "images",
    model: "gpt-image-2.6-flare",
    imageCapabilities: {
      supportsEditMask: true,
      backgrounds: ["transparent"],
      outputFormats: ["png"],
      qualities: [],
      resolutions: [],
      inputModes: ["image-to-image"],
      maxInputImages: 2,
      maxOutputs: 1,
    },
    description: "fixture",
    provider: "relay",
  },
  {
    id: "relay/images:nano-banana-2.1",
    displayName: "Nano",
    providerId: "relay",
    connectionId: "images",
    model: "nano-banana-2.1",
    imageCapabilities: {
      outputFormats: [],
      qualities: [],
      resolutions: ["auto"],
      inputModes: ["text-to-image", "image-to-image"],
      maxInputImages: 14,
      maxOutputs: 1,
    },
    description: "fixture",
    provider: "relay",
  },
  {
    id: "relay/images:seedream-v5.5",
    displayName: "Seedream 5.5",
    providerId: "relay",
    connectionId: "images",
    model: "seedream-v5.5",
    protocol: "openai-image",
    imageCapabilities: {
      outputFormats: ["png", "jpg"],
      qualities: [],
      resolutions: ["1k", "1.5k", "2k", "auto"],
      inputModes: ["text-to-image", "image-to-image"],
      maxInputImages: 10,
      maxOutputs: 1,
      backgrounds: ["auto", "opaque", "transparent"],
      supportsCustomSize: true,
    },
    description: "fixture",
    provider: "relay",
  },
  {
    id: "relay/images:single-image",
    displayName: "Single image",
    providerId: "relay",
    connectionId: "images",
    model: "single-image",
    imageCapabilities: {
      outputFormats: [],
      qualities: [],
      resolutions: [],
      inputModes: ["image-to-image"],
      maxInputImages: 1,
      maxOutputs: 1,
    },
    description: "fixture",
    provider: "relay",
  },
  {
    id: "relay/images:text-only",
    displayName: "Text only",
    providerId: "relay",
    connectionId: "images",
    model: "text-only",
    imageCapabilities: {
      outputFormats: [],
      qualities: [],
      resolutions: [],
      inputModes: ["text-to-image"],
      maxInputImages: 1,
      maxOutputs: 1,
    },
    description: "fixture",
    provider: "relay",
  },
];

describe("ImageActionSettings", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  function combo(index: number): HTMLElement {
    const value = screen.getAllByRole("combobox")[index];
    if (!value) throw new Error(`Missing combobox ${index}`);
    return value;
  }

  it.each(["/api/workspace/settings", "/api/image-models"])(
    "offers a retry for %s failures and keeps the loaded form on a refresh failure",
    async (failedPath) => {
      let failing = true;
      vi.stubGlobal("fetch", async (input: string) => {
        const path = new URL(input).pathname;
        if (failing && path === failedPath)
          return Response.json({}, { status: 503 });
        if (path === "/api/image-models")
          return Response.json({ models: imageModels });
        if (path === "/api/workspace/settings")
          return Response.json({ settings: {} });
        throw new Error(`Unexpected fixture request: ${path}`);
      });
      render(<ImageToolsSection token="fixture" action="decompose" />);
      expect(await screen.findByRole("alert")).toBeVisible();
      expect(screen.queryByRole("tablist")).toBeNull();

      failing = false;
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
      await screen.findByRole("tab", { name: "拆图层" });
      fireEvent.click(screen.getByRole("tab", { name: "高清" }));
      const tablist = screen.getByRole("tablist");

      failing = true;
      fireEvent.focus(window);
      expect(await screen.findByRole("alert")).toBeVisible();
      expect(screen.getByRole("tablist")).toBe(tablist);
      expect(screen.getByRole("tab", { name: "高清" })).toHaveAttribute(
        "aria-selected",
        "true",
      );

      failing = false;
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(screen.getByRole("tablist")).toBe(tablist);
    },
  );

  it("refreshes the tool catalog after directory and focus events", async () => {
    const relay: ImageModelInfo = {
      id: "relay/images:decompose",
      displayName: "Gemini layer fixture",
      description: "fixture",
      model: "decompose",
      protocol: "gemini",
      provider: "relay",
      providerId: "relay",
      connectionId: "images",
      imageCapabilities: {
        outputFormats: ["png"],
        qualities: [],
        resolutions: [],
        maxOutputs: 1,
        inputModes: ["image-to-image"],
        layerDecomposition: "dedicated-model",
      },
    };
    let models: ImageModelInfo[] = [];
    const fetch = vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === "/api/image-models") {
        expect(url.searchParams.get("imageTools")).toBe("true");
        return Response.json({ models });
      }
      if (url.pathname === "/api/workspace/settings")
        return Response.json({ settings: {} });
      throw new Error("Unexpected fixture request");
    });
    vi.stubGlobal("fetch", fetch);
    const view = render(
      <ImageToolsSection token="fixture" action="decompose" />,
    );
    const source = await screen.findByRole("combobox", { name: /^来源/ });
    const modelSource = within(source).getByRole("option", { name: /模型/ });
    fireEvent.change(source, {
      target: { value: modelSource.getAttribute("value") },
    });
    expect(screen.getByText(/启用支持拆图层的图像模型/)).toBeVisible();
    expect(screen.queryByText(/Seedream|OpenAI Images|真真/)).toBeNull();

    models = [relay];
    act(notifyModelDirectoryChanged);
    expect(
      await screen.findByRole("option", { name: /Gemini layer fixture/ }),
    ).toBeVisible();

    models = [];
    fireEvent.focus(window);
    await waitFor(() => {
      expect(
        screen.queryByRole("option", { name: /Gemini layer fixture/ }),
      ).toBeNull();
    });
    expect(
      fetch.mock.calls.filter(([input]) => input.includes("/api/image-models")),
    ).toHaveLength(3);
    expect(
      fetch.mock.calls.filter(([input]) =>
        input.includes("/api/workspace/settings"),
      ),
    ).toHaveLength(2);

    view.unmount();
    notifyModelDirectoryChanged();
    fireEvent.focus(window);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it.each(["cutout", "erase", "repaint", "expand", "upscale"] as const)(
    "shows all three source choices for %s",
    (action) => {
      render(
        <ImageActionSettings
          action={action}
          token="fixture"
          saved={undefined}
          imageModels={imageModels}
          onSave={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      const select = combo(0);
      const workflow = within(select).getByRole("option", {
        name: "RunningHub 工作流",
      });
      const app = within(select).getByRole("option", {
        name: "RunningHub 人工智能应用",
      });
      const models = within(select).getByRole("option", {
        name: "已接入的模型",
      });
      expect([
        workflow.textContent,
        app.textContent,
        models.textContent,
      ]).toEqual([
        "RunningHub 工作流",
        "RunningHub 人工智能应用",
        "已接入的模型",
      ]);
      expect(workflow).toBeEnabled();
      expect(app).toBeEnabled();
      expect(models).toBeEnabled();
    },
  );

  it("offers mask and multi-reference models but excludes single-input and text-only models", () => {
    render(
      <ImageActionSettings
        action="erase"
        token="fixture"
        saved={undefined}
        imageModels={imageModels}
        onSave={vi.fn()}
      />,
    );
    fireEvent.change(combo(0), { target: { value: "model" } });
    const options = within(combo(1)).getAllByRole("option");
    const values = options.map((option) => (option as HTMLOptionElement).value);
    expect(values).toContain("relay/images:gpt-image-2.6-flare");
    expect(values).toContain("relay/images:nano-banana-2.1");
    expect(values).not.toContain("relay/images:single-image");
    expect(values).not.toContain("relay/images:text-only");
  });

  it.each(["cutout", "erase", "repaint", "expand", "upscale"] as const)(
    "offers Seedream 5.5 for %s",
    (action) => {
      render(
        <ImageActionSettings
          action={action}
          token="fixture"
          saved={undefined}
          imageModels={imageModels}
          onSave={vi.fn()}
        />,
      );
      fireEvent.change(combo(0), { target: { value: "model" } });
      expect(
        within(combo(1)).getByRole("option", {
          name: /Seedream 5.5/,
        }),
      ).toBeInTheDocument();
    },
  );

  it("excludes Seedream 5.5 when its connection uses the responses protocol", () => {
    render(
      <ImageActionSettings
        action="cutout"
        token="fixture"
        saved={undefined}
        imageModels={imageModels
          .filter((model) => model.id.endsWith("seedream-v5.5"))
          .map(
            (model): ImageModelInfo => ({
              ...model,
              protocol: "responses",
              imageCapabilities: {
                outputFormats: ["png", "jpg"],
                qualities: [],
                resolutions: ["1k", "1.5k", "2k", "auto"],
                inputModes: ["text-to-image"],
                maxInputImages: 0,
                maxOutputs: 1,
              },
            }),
          )}
        onSave={vi.fn()}
      />,
    );
    fireEvent.change(combo(0), { target: { value: "model" } });
    expect(
      within(combo(1)).queryByRole("option", { name: /Seedream 5.5/ }),
    ).not.toBeInTheDocument();
  });

  it("restores the actual RunningHub app and its fields after saving and reloading global settings", async () => {
    const definition: Definition = {
      id: "00000000-0000-4000-8000-000000000002",
      connectionId: "runninghub",
      sourceType: "app",
      webappId: "123",
      revision: 1,
      name: "主体提取",
      archived: false,
      signature: "fixture",
      fields: [
        {
          slotId: "image",
          nodeId: "1",
          fieldName: "image",
          classType: "LoadImage",
          kind: "image",
          label: "上传处理的图片",
          required: true,
        },
        {
          slotId: "resolution",
          nodeId: "2",
          fieldName: "resolution",
          classType: "Number",
          kind: "number",
          label: "处理分辨率",
          required: false,
          defaultValue: 1024,
        },
      ],
    };
    let imageActions: WorkflowActions = {};
    let catalogReads = 0;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === "/api/runninghub/definitions") {
        catalogReads++;
        return Response.json({ definitions: [definition] });
      }
      if (path === "/api/image-models") return Response.json({ models: [] });
      if (path === "/api/workspace/settings") {
        if (init?.method === "PUT") {
          imageActions = JSON.parse(String(init.body)).imageActions;
        }
        return Response.json({ settings: { imageActions } });
      }
      throw new Error(`Unexpected request: ${path}`);
    });

    const tools = <ImageToolsSection token="fixture" action="upscale" />;
    const first = render(tools);
    const appSource = "runninghub:app";
    const appValue = `${definition.id}:${definition.revision}`;
    fireEvent.change(await screen.findByRole("combobox", { name: /^来源/ }), {
      target: { value: appSource },
    });
    expect(screen.getByRole("tab", { name: "高清" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await screen.findByRole("option", { name: "主体提取 · v1" });
    fireEvent.change(screen.getByRole("combobox", { name: /^AI 应用/ }), {
      target: { value: appValue },
    });
    fireEvent.change(screen.getByRole("combobox", { name: /^原图字段/ }), {
      target: { value: "image" },
    });
    expect(screen.queryByRole("combobox", { name: /蒙版/ })).toBeNull();
    fireEvent.change(screen.getByRole("spinbutton", { name: "处理分辨率" }), {
      target: { value: "2048" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存绑定" }));
    await screen.findByText("已保存绑定");
    expect(imageActions.upscale).toEqual({
      type: "runninghub",
      variant: "app",
      definitionId: definition.id,
      revision: 1,
      map: { image: "image", params: { resolution: 2048 } },
    });

    async function expectSavedApp() {
      expect(
        await screen.findByRole("combobox", { name: /^来源/ }),
      ).toHaveValue(appSource);
      await screen.findByRole("option", { name: "主体提取 · v1" });
      expect(screen.getByRole("combobox", { name: /^AI 应用/ })).toHaveValue(
        appValue,
      );
      expect(screen.getByRole("combobox", { name: /^原图字段/ })).toHaveValue(
        "image",
      );
      expect(
        screen.getByRole("spinbutton", { name: "处理分辨率" }),
      ).toHaveValue(2048);
    }
    await expectSavedApp();
    expect(catalogReads).toBe(1);
    first.unmount();
    const reopened = render(tools);
    await expectSavedApp();
    expect(catalogReads).toBe(2);
    fireEvent.change(screen.getByRole("spinbutton", { name: "处理分辨率" }), {
      target: { value: "3072" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存绑定" }));
    await waitFor(() =>
      expect(imageActions.upscale).toMatchObject({
        map: { params: { resolution: 3072 } },
      }),
    );
    expect(catalogReads).toBe(2);
    fireEvent.change(screen.getByRole("spinbutton", { name: "处理分辨率" }), {
      target: { value: "2048" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存绑定" }));
    await waitFor(() =>
      expect(imageActions.upscale).toMatchObject({
        map: { params: { resolution: 2048 } },
      }),
    );
    expect(catalogReads).toBe(2);
    reopened.unmount();

    // Older bindings have the definition ID but did not store the variant.
    imageActions = {
      upscale: {
        ...imageActions.upscale,
        type: "runninghub",
        variant: undefined,
      },
    };
    render(tools);
    await waitFor(expectSavedApp);
  });

  it.each(["cutout", "erase", "repaint", "expand", "upscale"] as const)(
    "saves a model binding for %s",
    async (action) => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(
        <ImageActionSettings
          action={action}
          token="fixture"
          saved={undefined}
          imageModels={imageModels}
          onSave={onSave}
        />,
      );
      fireEvent.change(combo(0), { target: { value: "model" } });
      fireEvent.change(combo(1), {
        target: { value: "relay/images:gpt-image-2.6-flare" },
      });
      fireEvent.click(screen.getByRole("button", { name: "保存绑定" }));
      await waitFor(() =>
        expect(onSave).toHaveBeenCalledWith({
          type: "model",
          connectionId: "relay/images",
          modelId: "gpt-image-2.6-flare",
        }),
      );
    },
  );

  it("keeps the saved binding visible immediately after saving", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <ImageActionSettings
        action="erase"
        token="fixture"
        saved={undefined}
        imageModels={imageModels}
        onSave={onSave}
      />,
    );
    fireEvent.change(combo(0), {
      target: { value: "model" },
    });
    fireEvent.change(combo(1), {
      target: { value: "relay/images:gpt-image-2.6-flare" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存绑定" }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        type: "model",
        connectionId: "relay/images",
        modelId: "gpt-image-2.6-flare",
      }),
    );
    expect(screen.getAllByRole("combobox")[0]).toHaveValue("model");
    expect(screen.getByText("已保存绑定")).toBeInTheDocument();
  });

  it("keeps the workspace binding after closing and reopening", async () => {
    function Parent() {
      const [globalSource, setGlobalSource] = useState<WorkflowActionSource>();
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen(!open)}>
            {open ? "关闭面板" : "打开面板"}
          </button>
          {open && (
            <ImageActionSettings
              action="erase"
              token="fixture"
              saved={globalSource}
              imageModels={imageModels}
              onSave={async (source) => setGlobalSource(source)}
            />
          )}
        </>
      );
    }

    render(<Parent />);
    fireEvent.change(combo(0), { target: { value: "model" } });
    fireEvent.change(combo(1), {
      target: { value: "relay/images:gpt-image-2.6-flare" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存绑定" }));

    await waitFor(() => expect(combo(0)).toHaveValue("model"));
    expect(combo(1)).toHaveValue("relay/images:gpt-image-2.6-flare");

    fireEvent.click(screen.getByRole("button", { name: "关闭面板" }));
    fireEvent.click(screen.getByRole("button", { name: "打开面板" }));
    await waitFor(() => expect(combo(0)).toHaveValue("model"));
    expect(combo(1)).toHaveValue("relay/images:gpt-image-2.6-flare");
  });

  it("clears a workspace binding after selecting the empty option", async () => {
    const saved = {
      type: "model",
      connectionId: "relay/images",
      modelId: "gpt-image-2.6-flare",
    } as const;
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <ImageActionSettings
        action="erase"
        token="fixture"
        saved={saved}
        imageModels={imageModels}
        onSave={onSave}
      />,
    );
    fireEvent.change(combo(0), { target: { value: "" } });
    fireEvent.click(
      screen.getByRole("button", {
        name: "清除配置",
      }),
    );
    expect(await screen.findByText("已清除绑定")).toBeVisible();
    expect(onSave).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(combo(0)).toHaveValue("");
  });

  it.each(["workflow", "app"] as const)(
    "explains the required repaint mask channel for %s",
    async (variant) => {
      const definition = {
        id: "00000000-0000-4000-8000-000000000002",
        connectionId: "runninghub",
        sourceType: variant,
        revision: 1,
        name: "Fixture repaint",
        archived: false,
        signature: "fixture",
        fields: ["image", "mask", "prompt"].map((slotId) => ({
          slotId,
          nodeId: slotId,
          fieldName: slotId,
          classType: "LoadImage",
          kind: slotId === "prompt" ? "text" : "image",
          label: slotId,
          required: true,
        })),
      };
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockImplementation(async () =>
            Response.json({ definitions: [definition] }),
          ),
      );
      render(
        <ImageActionSettings
          action="repaint"
          token="fixture"
          saved={{
            type: "runninghub",
            variant,
            definitionId: definition.id,
            revision: 1,
            map: { image: "image", mask: "mask", prompt: "prompt" },
          }}
          onSave={vi.fn()}
          imageModels={imageModels}
        />,
      );
      expect(
        await screen.findByText(
          variant === "app"
            ? /AI 应用不会自动改写内部蒙版通道/
            : /请选择读取图像亮度的蒙版输入/,
        ),
      ).toBeVisible();
    },
  );
});
