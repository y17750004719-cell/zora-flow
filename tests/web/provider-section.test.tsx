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
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProviderSection } from "@/components/provider-section";

const fetchProviderSettings = vi.hoisted(() => vi.fn());
const createProviderConnection = vi.hoisted(() => vi.fn());
const updateProviderSettings = vi.hoisted(() => vi.fn());
const deleteProviderConnection = vi.hoisted(() => vi.fn());
const fetchAvailableModels = vi.hoisted(() => vi.fn());
const fetchModelsFromTemporaryConnection = vi.hoisted(() => vi.fn());
const updateProviderConnection = vi.hoisted(() => vi.fn());
const testProviderConnection = vi.hoisted(() => vi.fn());
const showToast = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider-settings-api", () => ({
  fetchProviderSettings,
  createProviderConnection,
  testProviderConnection,
  updateProviderSettings,
  deleteProviderConnection,
  fetchAvailableModels,
  fetchModelsFromTemporaryConnection,
  updateProviderConnection,
}));

vi.mock("@/components/toast", () => ({
  useToast: () => ({ success: showToast, error: showToast, toast: showToast }),
}));

afterEach(cleanup);

describe("ProviderSection", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    fetchProviderSettings.mockResolvedValue({
      builtinProviderIds: ["deepseek", "ZHENZHEN"],
      providers: [
        {
          providerId: "change2pro",
          connectionId: "chat-responses",
          displayName: "C2P",
          protocol: "responses",
          baseUrl: "https://api.example/v1",
          capabilities: ["chat"],
          models: ["gpt-6-sol"],
          enabled: true,
          hasKey: true,
          keyPreview: "secret-k********1234",
        },
        {
          providerId: "change2pro",
          connectionId: "image-openai",
          protocol: "openai-image",
          baseUrl: "https://api.example/v1",
          capabilities: ["image"],
          models: ["gpt-image-2", "seedream-v5.5"],
          enabled: true,
          hasKey: true,
          keyPreview: "img***et",
        },
      ],
    });
    updateProviderSettings.mockImplementation(async () =>
      fetchProviderSettings(),
    );
    const discoveredModels = {
      total: 3,
      models: {
        chat: ["gpt-6-sol", "new-chat"],
        image: ["flux-pro"],
        video: [],
      },
      raw: ["gpt-6-sol", "new-chat", "flux-pro"],
      failures: [],
    };
    fetchAvailableModels.mockResolvedValue(discoveredModels);
    fetchModelsFromTemporaryConnection.mockResolvedValue(discoveredModels);
    updateProviderConnection.mockImplementation(
      async (_token, connectionId, { models }) => {
        const { providers } = await fetchProviderSettings();
        return {
          providers: providers.map(
            (connection: { connectionId: string; models: string[] }) =>
              connection.connectionId === connectionId
                ? { ...connection, models }
                : connection,
          ),
        };
      },
    );
  });

  it("creates, tests, lists and edits an image search connection with custom proxy", async () => {
    const user = userEvent.setup();
    const { providers } = await fetchProviderSettings();
    const expected = {
      protocol: "image-search",
      baseUrl: "https://serpapi.com",
      capabilities: ["search"],
      models: [],
      imageSearchConfig: {
        engine: "serpapi",
        priority: 10,
        safeSearch: "strict",
      },
      proxy: { mode: "custom", url: "http://127.0.0.1:7897" },
    };
    testProviderConnection.mockResolvedValue({
      message: "连接成功",
      latencyMs: 8,
    });
    createProviderConnection.mockImplementationOnce(async (_token, value) => ({
      connection: value,
      providers: [...providers, value],
    }));
    render(<ProviderSection />);
    await user.click(await screen.findByRole("button", { name: "添加连接" }));
    await user.selectOptions(screen.getByLabelText("协议"), "image-search");
    expect(screen.getByLabelText("基础 URL")).toHaveValue(
      "https://google.serper.dev",
    );
    expect(screen.queryByLabelText("能力")).toBeNull();
    for (const name of ["Tavily", "Brave", "SerpAPI"])
      await user.click(screen.getByText(name, { exact: true }));
    await user.click(screen.getByText("优先 · 10"));
    await user.click(screen.getByText("严格"));
    await user.click(screen.getByText("单独代理", { exact: true }));
    await user.type(
      screen.getByLabelText("单独代理地址"),
      "http://127.0.0.1:7897",
    );
    await user.type(screen.getByLabelText("API 密钥"), "fixture-key");
    await user.click(screen.getByRole("button", { name: "测试连接" }));
    expect(await screen.findByText(/连接成功/)).toBeVisible();
    const connectionId =
      screen.getByLabelText<HTMLInputElement>("系统连接 ID").value;
    expect(testProviderConnection).toHaveBeenCalledWith(
      "local",
      expect.objectContaining({
        imageSearchConfig: expected.imageSearchConfig,
        proxy: expected.proxy,
        newProvider: true,
      }),
    );
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(createProviderConnection).toHaveBeenCalledWith(
      "local",
      expect.objectContaining(expected),
    );
    expect(await screen.findByText("图片搜索 · SerpAPI")).toBeVisible();
    expect(
      screen
        .getByRole("article", { name: `连接 ${connectionId}` })
        .querySelector('[data-provider-logo="serpapi"]'),
    ).toHaveTextContent("SA");
    expect(screen.getByText("引擎与策略")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: `编辑连接 ${connectionId}` }),
    );
    expect(screen.getByLabelText("基础 URL")).toHaveValue(
      "https://serpapi.com",
    );
    await user.click(screen.getByRole("switch", { name: "启用此连接" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(updateProviderSettings).toHaveBeenCalledWith("local", [
      expect.objectContaining({ ...expected, enabled: false }),
    ]);
  });

  it("lets a connection declare chat, image and video API capabilities", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 chat-responses" }),
    );
    await user.selectOptions(screen.getByLabelText("能力"), "chat,image,video");
    expect(screen.getByLabelText("能力")).toHaveValue("chat,image,video");
    expect(
      screen.getByText("可在下方自定义各模型的类别。"),
    ).toBeInTheDocument();
  });

  it("renders one unique base-model datalist for a multi-model connection", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 image-openai" }),
    );
    const datalists = document.querySelectorAll("datalist");
    expect(datalists).toHaveLength(1);
    const datalistId = datalists[0]?.id;
    expect(datalistId).toBeTruthy();
    expect(
      document.querySelectorAll(`[list="${datalistId}"]`).length,
    ).toBeGreaterThan(1);
  });

  it("keeps ZHENZHEN visible and saves image settings with disabled chat and video connections", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: /ZHENZHEN 未配置/ }),
    );
    expect(
      screen.getByRole("heading", { name: "ZHENZHEN" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("对话协议")).not.toBeInTheDocument();
    expect(
      screen.getByText("API 基础地址: https://api.seedance.nz/v1"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("启用 ZHENZHEN 图像")).not.toBeChecked();
    expect(
      screen.queryByRole("button", { name: /删除连接/ }),
    ).not.toBeInTheDocument();
    for (const name of ["异步图片生成 · 自动轮询", "异步视频生成 · 自动轮询"]) {
      expect(screen.getByLabelText(name)).toBeInTheDocument();
    }
    await user.type(screen.getByLabelText("API 密钥"), "new-zhenzhen-key");
    await user.click(screen.getByLabelText("启用 ZHENZHEN 图像"));
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(updateProviderSettings).toHaveBeenCalledOnce());
    expect(updateProviderSettings.mock.calls[0]?.[1]).toEqual([
      {
        providerId: "ZHENZHEN",
        connectionId: "z-image",
        protocol: "openai-image",
        baseUrl: "https://api.seedance.nz/v1",
        capabilities: ["image"],
        enabled: true,
        models: [
          "zhenzhen-image-g-v2.6-sunburst",
          "zhenzhen-image-g-v2.6-lowprice",
          "zhenzhen-image-g-v2.6-flare",
        ],
        apiKey: "new-zhenzhen-key",
      },
      {
        providerId: "ZHENZHEN",
        connectionId: "z-chat",
        protocol: "chat-completions",
        baseUrl: "https://api.seedance.nz/v1",
        capabilities: ["chat"],
        models: [],
        enabled: false,
        apiKey: "new-zhenzhen-key",
      },
      {
        providerId: "ZHENZHEN",
        connectionId: "z-video",
        protocol: "openai-video",
        baseUrl: "https://api.seedance.nz/v1",
        capabilities: ["video"],
        models: [],
        enabled: false,
        apiKey: "new-zhenzhen-key",
      },
    ]);
  });

  it("uses the backend provider catalog and restores the plugin entry only after enabling", async () => {
    const user = userEvent.setup();
    fetchProviderSettings.mockResolvedValueOnce({
      builtinProviderIds: ["deepseek"],
      providers: [],
    });
    fetchProviderSettings.mockResolvedValue({
      builtinProviderIds: ["deepseek", "ZHENZHEN"],
      providers: [
        {
          providerId: "ZHENZHEN",
          connectionId: "z-video",
          protocol: "openai-video",
          baseUrl: "https://api.seedance.nz/v1",
          capabilities: ["video"],
          models: ["MiniMax-H3"],
          enabled: true,
          hasKey: true,
          keyPreview: "********",
          isBuiltin: true,
        },
      ],
    });
    const first = render(<ProviderSection />);
    await screen.findByLabelText("启用 DeepSeek 对话");
    expect(screen.queryByText("ZHENZHEN")).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("启用 ZHENZHEN 视频"),
    ).not.toBeInTheDocument();
    first.unmount();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: /ZHENZHEN 已启用/ }),
    );
    expect(screen.getByLabelText("启用 ZHENZHEN 视频")).toBeEnabled();
    expect(screen.getByLabelText("启用 ZHENZHEN 视频")).toBeChecked();
  });

  it("saves all three ZHENZHEN model groups with independent enable switches and one shared key", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: /ZHENZHEN 未配置/ }),
    );
    await user.type(screen.getByLabelText("API 密钥"), "shared-key");
    await user.click(screen.getByText("高级选项：手动编辑模型"));
    const models = screen.getByLabelText("ZHENZHEN 模型 ID");
    await user.clear(models);
    await user.type(
      models,
      "zhenzhen/gk-4.6, zhenzhen-image-g-v2.6-flare, zhenzhen-video-gk-v15",
    );
    await user.click(screen.getByLabelText("启用 ZHENZHEN 对话"));
    await user.click(screen.getByLabelText("启用 ZHENZHEN 视频"));
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(updateProviderSettings).toHaveBeenCalledOnce());
    expect(updateProviderSettings.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({
        connectionId: "z-image",
        models: ["zhenzhen-image-g-v2.6-flare"],
        enabled: false,
        apiKey: "shared-key",
      }),
      expect.objectContaining({
        connectionId: "z-chat",
        models: ["zhenzhen/gk-4.6"],
        enabled: true,
        apiKey: "shared-key",
      }),
      expect.objectContaining({
        connectionId: "z-video",
        models: ["zhenzhen-video-gk-v15"],
        enabled: true,
        apiKey: "shared-key",
      }),
    ]);
  });

  it("separates the two built-in forms and preserves the existing ZHENZHEN models and saved key", async () => {
    const user = userEvent.setup();
    const zhenzhen = {
      providerId: "ZHENZHEN",
      connectionId: "z-image",
      protocol: "openai-image",
      baseUrl: "https://api.seedance.nz/v1",
      capabilities: ["image"],
      enabled: true,
      models: ["zhenzhen-image-g-v2.6-flare"],
      hasKey: true,
      keyPreview: "existing********key",
      isBuiltin: true,
    };
    fetchProviderSettings.mockResolvedValue({
      builtinProviderIds: ["deepseek", "ZHENZHEN"],
      providers: [
        {
          providerId: "deepseek",
          connectionId: "deepseek-official",
          protocol: "responses",
          baseUrl: "https://api.deepseek.com",
          capabilities: ["chat"],
          models: ["deepseek-flash"],
          enabled: true,
          hasKey: true,
          keyPreview: "deepseek********key",
          isBuiltin: true,
        },
        zhenzhen,
      ],
    });
    render(<ProviderSection />);
    expect(await screen.findByLabelText("DeepSeek 模型 ID")).toHaveValue(
      "deepseek-flash",
    );
    await user.click(screen.getByRole("button", { name: /ZHENZHEN 已启用/ }));
    expect(screen.getByLabelText("ZHENZHEN 模型 ID")).toHaveValue(
      "zhenzhen-image-g-v2.6-flare",
    );
    expect(screen.getByLabelText("API 密钥")).toHaveAttribute(
      "placeholder",
      zhenzhen.keyPreview,
    );
    expect(screen.queryByText("z-image")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "拉取模型" }));
    expect(fetchAvailableModels).toHaveBeenCalledWith(expect.any(String), {
      connectionId: "z-image",
    });
    expect(fetchModelsFromTemporaryConnection).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "取消" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(updateProviderSettings).toHaveBeenCalledOnce());
    expect(updateProviderSettings.mock.calls[0]?.[1][0]).toMatchObject({
      connectionId: "z-image",
      models: zhenzhen.models,
      enabled: true,
    });
    expect(updateProviderSettings.mock.calls[0]?.[1][0]).not.toHaveProperty(
      "apiKey",
    );
    updateProviderSettings.mockClear();
    await user.click(
      screen.getByRole("button", { name: "清除已保存的 API 密钥" }),
    );
    expect(screen.getByLabelText("启用 ZHENZHEN 图像")).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(updateProviderSettings).toHaveBeenCalledOnce());
    expect(updateProviderSettings.mock.calls[0]?.[1][0]).toMatchObject({
      connectionId: "z-image",
      enabled: false,
      clearApiKey: true,
    });
    expect(deleteProviderConnection).not.toHaveBeenCalled();
  });

  it("previews ZHENZHEN with an unsaved key without persisting it", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: /ZHENZHEN 未配置/ }),
    );
    await user.type(screen.getByLabelText("API 密钥"), "temporary-key");
    await user.click(screen.getByRole("button", { name: "拉取模型" }));
    await waitFor(() =>
      expect(fetchModelsFromTemporaryConnection).toHaveBeenCalledWith(
        expect.any(String),
        {
          providerId: "ZHENZHEN",
          protocol: "openai-image",
          baseUrl: "https://api.seedance.nz/v1",
          apiKey: "temporary-key",
        },
      ),
    );
    expect(updateProviderSettings).not.toHaveBeenCalled();
    expect(fetchAvailableModels).not.toHaveBeenCalled();
  });

  it("requires confirmation before deleting a provider connection", async () => {
    const user = userEvent.setup();
    deleteProviderConnection.mockResolvedValue({
      providers: [],
    });
    render(<ProviderSection />);
    await screen.findByRole("region", { name: "连接" });
    const connection = screen
      .getByRole("heading", { name: "chat-responses" })
      .closest("article");
    expect(connection).not.toBeNull();
    await user.click(
      within(connection as HTMLElement).getByRole("button", {
        name: /删除连接/,
      }),
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("删除供应商连接");
    expect(dialog).toHaveTextContent(
      "确定删除「chat-responses」吗？删除后该连接的本地配置将被移除。",
    );
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(deleteProviderConnection).not.toHaveBeenCalled();

    await user.click(
      within(connection as HTMLElement).getByRole("button", {
        name: /删除连接/,
      }),
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "删除" }),
    );
    await waitFor(() =>
      expect(deleteProviderConnection).toHaveBeenCalledWith(
        expect.any(String),
        "chat-responses",
      ),
    );
  });

  it("blocks repeated deletes while a connection is being removed and allows retry on failure", async () => {
    const user = userEvent.setup();
    let rejectDelete: (error: Error) => void = () => {};
    deleteProviderConnection.mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectDelete = reject;
      }),
    );
    render(<ProviderSection />);
    const remove = (id: string) => {
      const article = screen
        .getByRole("heading", { name: id })
        .closest("article");
      if (!article) throw new Error(`Missing connection ${id}`);
      return within(article).getByRole("button", {
        name: /删除连接/,
      });
    };
    await screen.findByRole("region", { name: "连接" });
    const trigger = remove("chat-responses");
    const other = remove("image-openai");
    await user.click(trigger);
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "删除" }),
    );
    expect(trigger).toBeDisabled();
    expect(other).toBeDisabled();
    await user.dblClick(trigger);
    await user.click(other);
    expect(deleteProviderConnection).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await act(async () => rejectDelete(new Error("Delete failed")));
    expect(screen.getByText("Delete failed")).toBeVisible();
    expect(trigger).toBeEnabled();
    await user.click(trigger);
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  it.each([
    {
      name: "DeepSeek",
      providerId: "deepseek",
      connectionId: "deepseek-official",
      protocol: "responses",
      baseUrl: "https://api.deepseek.com",
      capability: "chat",
      listName: "对话模型",
      models: ["deepseek-flash", "deepseek-v4-pro"],
      extraModel: "deepseek-chat",
    },
    {
      name: "ZHENZHEN",
      providerId: "ZHENZHEN",
      connectionId: "z-image",
      protocol: "openai-image",
      baseUrl: "https://api.seedance.nz/v1",
      capability: "image",
      listName: "图像模型",
      models: ["zhenzhen-image-g-v2.6-sunburst", "zhenzhen-image-g-v2.6-flare"],
      extraModel: "zhenzhen-image-g-v2.6-lowprice",
    },
  ])(
    "lists, edits and clears $name models like custom providers",
    async (provider) => {
      const user = userEvent.setup();
      fetchProviderSettings.mockResolvedValue({
        builtinProviderIds: ["deepseek", "ZHENZHEN"],
        providers: [
          {
            providerId: provider.providerId,
            connectionId: provider.connectionId,
            protocol: provider.protocol,
            baseUrl: provider.baseUrl,
            capabilities: [provider.capability],
            models: provider.models,
            enabled: false,
            hasKey: true,
            keyPreview: "saved********key",
            isBuiltin: true,
          },
        ],
      });
      render(<ProviderSection />);
      await user.click(
        await screen.findByRole("button", {
          name: new RegExp(`^${provider.name} 已停用`),
        }),
      );

      const modelItems = () =>
        within(
          screen.getByRole("list", {
            name: provider.listName,
          }),
        )
          .getAllByRole("listitem")
          .map((item) => item.textContent);
      expect(modelItems()).toEqual(provider.models);
      expect(
        screen.getByText("高级选项：手动编辑模型").closest("details"),
      ).not.toHaveAttribute("open");
      await user.click(screen.getByText("高级选项：手动编辑模型"));
      const editor = screen.getByLabelText(`${provider.name} 模型 ID`);
      await user.clear(editor);
      await user.type(
        editor,
        `${provider.extraModel}, ${provider.models[0]}, ${provider.extraModel}`,
      );
      expect(modelItems()).toEqual([provider.extraModel, provider.models[0]]);

      await user.click(screen.getByRole("button", { name: "保存" }));
      await waitFor(() =>
        expect(updateProviderSettings).toHaveBeenCalledOnce(),
      );
      expect(updateProviderSettings.mock.calls[0]?.[1][0]).toMatchObject({
        models: [provider.extraModel, provider.models[0]],
        enabled: false,
      });
      expect(updateProviderSettings.mock.calls[0]?.[1][0]).not.toHaveProperty(
        "apiKey",
      );
      updateProviderSettings.mockClear();
      await user.click(screen.getByRole("button", { name: "清除全部模型" }));
      expect(
        screen.queryByRole("list", { name: provider.listName }),
      ).not.toBeInTheDocument();
      expect(screen.getByText(/尚未配置模型/)).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "清除全部模型" }),
      ).toBeDisabled();
      expect(updateProviderSettings).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: "保存" }));
      await waitFor(() =>
        expect(updateProviderSettings).toHaveBeenCalledOnce(),
      );
      expect(updateProviderSettings.mock.calls[0]?.[1][0]).toMatchObject({
        models: [],
        enabled: false,
      });
    },
  );

  it("keeps 取消 available for an empty or invalid new provider", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(await screen.findByRole("button", { name: "添加供应商" }));
    const cancel = screen.getByRole("button", { name: "取消" });
    expect(cancel).toBeEnabled();
    await user.type(screen.getByLabelText("供应商 ID"), "change2pro");
    expect(cancel).toBeEnabled();
    await user.click(cancel);
    expect(screen.queryByLabelText("供应商 ID")).not.toBeInTheDocument();
  });

  it("groups connections by provider and shows the selected provider's connections", async () => {
    render(<ProviderSection />);

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /2 个连接/i }),
      ).toBeInTheDocument(),
    );
    expect(
      within(screen.getByRole("region", { name: "连接" })).getByText(
        "2 个连接",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "复制连接 ID chat-responses" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "复制连接 ID image-openai" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /添加连接/i }),
    ).toBeInTheDocument();
  });

  it("keeps the official DeepSeek entry visible before it is configured", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);

    const deepseek = await screen.findByRole("button", {
      name: /DeepSeek 未配置/,
    });
    expect(deepseek).toBeInTheDocument();
    await user.click(deepseek);
    expect(
      await screen.findByText("API 基础地址: https://api.deepseek.com"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Responses" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByText("POST https://api.deepseek.com/responses"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Chat Completions" }));
    expect(
      screen.getByText("POST https://api.deepseek.com/chat/completions"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("GET https://api.deepseek.com/models"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("DeepSeek 模型 ID")).toHaveValue(
      "deepseek-flash, deepseek-v4-pro",
    );
  });

  it("shows the official entry as not configured after its key is cleared", async () => {
    fetchProviderSettings.mockResolvedValueOnce({
      builtinProviderIds: ["deepseek", "ZHENZHEN"],
      providers: [
        {
          providerId: "deepseek",
          connectionId: "deepseek-official",
          protocol: "responses",
          baseUrl: "https://api.deepseek.com",
          capabilities: ["chat"],
          models: ["deepseek-flash"],
          enabled: false,
          hasKey: false,
          keyPreview: "",
          isBuiltin: true,
        },
      ],
    });
    render(<ProviderSection />);

    expect(
      await screen.findByRole("button", { name: /DeepSeek 未配置/ }),
    ).toBeInTheDocument();
  });

  it("saves the official connection with the fixed endpoint and built-in identity", async () => {
    const user = userEvent.setup();
    const providers = [
      {
        providerId: "change2pro",
        connectionId: "chat-responses",
        protocol: "responses",
        baseUrl: "https://api.example/v1",
        capabilities: ["chat"],
        models: ["gpt-6-sol"],
        enabled: true,
        hasKey: true,
        keyPreview: "secret-k********1234",
      },
      {
        providerId: "deepseek",
        connectionId: "deepseek-official",
        protocol: "responses",
        baseUrl: "https://api.deepseek.com",
        capabilities: ["chat"],
        models: ["deepseek-flash"],
        enabled: true,
        hasKey: true,
        keyPreview: "secret-k********1234",
        isBuiltin: true,
      },
    ];
    updateProviderSettings.mockResolvedValueOnce({ providers });
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: /DeepSeek 未配置/ }),
    );
    expect(screen.getByLabelText("启用 DeepSeek 对话")).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Chat Completions" }));
    await user.type(screen.getByLabelText("API 密钥"), "deepseek-secret");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(updateProviderSettings).toHaveBeenCalledOnce());
    expect(updateProviderSettings.mock.calls[0]?.[1]).toEqual([
      {
        providerId: "deepseek",
        connectionId: "deepseek-official",
        protocol: "chat-completions",
        baseUrl: "https://api.deepseek.com",
        capabilities: ["chat"],
        models: ["deepseek-flash", "deepseek-v4-pro"],
        enabled: true,
        webToolsEnabled: false,
        apiKey: "deepseek-secret",
      },
    ]);
  });

  it.each([
    {
      name: "shows the saved preview without submitting it",
      async edit(user: ReturnType<typeof userEvent.setup>, input: HTMLElement) {
        expect(input).toHaveValue("secret-k********1234");
        expect(input).toHaveAttribute("type", "text");
        expect(
          screen.getByRole("button", { name: "清除 API 密钥" }),
        ).toBeEnabled();
        await user.click(input);
        expect(input).toHaveValue("");
        await user.tab();
        expect(input).toHaveValue("secret-k********1234");
      },
      absent: ["apiKey", "clearApiKey"],
    },
    {
      name: "submits only the newly typed key",
      async edit(user: ReturnType<typeof userEvent.setup>, input: HTMLElement) {
        await user.type(input, "new-secret-key-456");
        expect(input).toHaveAttribute("type", "password");
      },
      expected: { apiKey: "new-secret-key-456" },
      absent: ["clearApiKey"],
    },
    {
      name: "clears a saved key without typing a replacement",
      async edit(user: ReturnType<typeof userEvent.setup>, input: HTMLElement) {
        const clear = screen.getByRole("button", { name: "清除 API 密钥" });
        await user.click(clear);
        expect(input).toHaveValue("");
        expect(clear).toBeDisabled();
      },
      expected: { clearApiKey: true },
      absent: ["apiKey"],
    },
  ])("$name", async ({ edit, expected, absent }) => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 chat-responses" }),
    );
    await edit(user, screen.getByLabelText("API 密钥"));
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(updateProviderSettings).toHaveBeenCalledOnce());
    const patch = updateProviderSettings.mock.calls[0]?.[1][0];
    if (expected) expect(patch).toMatchObject(expected);
    for (const key of absent) expect(patch).not.toHaveProperty(key);
  });

  it("starts new connections with an empty key instead of another connection's preview", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(await screen.findByRole("button", { name: /添加连接/i }));

    expect(screen.getByLabelText("API 密钥")).toHaveValue("");
    expect(
      screen.getByRole("button", { name: "清除 API 密钥" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "测试并拉取模型" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "测试并拉取模型" }),
    ).toHaveAttribute("title", "请填写基础 URL 和 API 密钥");
    expect(screen.getByText(/尚未配置模型/)).toBeInTheDocument();
    expect(
      screen.getByText("高级选项：手动编辑模型").closest("details"),
    ).not.toHaveAttribute("open");
  });

  it.each([
    {
      entry: "添加供应商",
      baseUrl: "https://beeapi.ai",
      prefilled: false,
    },
    {
      entry: "添加连接",
      baseUrl: "https://api.example/v1",
      prefilled: true,
    },
  ])(
    "previews models through $entry and saves the connection once",
    async ({ entry, baseUrl, prefilled }) => {
      const settings = await fetchProviderSettings();
      createProviderConnection.mockImplementationOnce(
        async (_token, input) => ({
          providers: [
            ...settings.providers,
            {
              ...settings.providers[0],
              providerId: input.providerId,
              connectionId: input.connectionId,
              displayName: "Primary relay",
              baseUrl,
              models: ["new-chat"],
            },
          ],
        }),
      );
      const user = userEvent.setup();
      render(<ProviderSection />);
      expect(
        await screen.findByRole("button", {
          name: /change2pro.*2 个连接/i,
        }),
      ).toBeInTheDocument();
      await user.click(await screen.findByRole("button", { name: entry }));
      const systemId = screen.getByLabelText<HTMLInputElement>("系统连接 ID");
      const connectionId = systemId.value;
      expect(systemId).toHaveAttribute("readonly");
      expect(connectionId).toMatch(/^conn-[0-9a-f-]{36}$/);
      expect(screen.getByLabelText("供应商 ID")).toHaveValue(
        prefilled ? "change2pro" : "",
      );
      if (!prefilled) {
        await user.type(screen.getByLabelText("供应商 ID"), "OpenRouter");
        const urlInput = screen.getByLabelText("基础 URL");
        await user.clear(urlInput);
        await user.type(urlInput, baseUrl);
      }
      expect(
        screen.queryByLabelText("Display name (optional)"),
      ).not.toBeInTheDocument();
      expect(systemId).toHaveValue(connectionId);
      const fetchButton = screen.getByRole("button", {
        name: "测试并拉取模型",
      });
      expect(fetchButton).toBeDisabled();
      await user.type(screen.getByLabelText("API 密钥"), "temporary-secret");
      expect(fetchButton).toBeEnabled();
      await user.click(fetchButton);
      expect(fetchModelsFromTemporaryConnection).toHaveBeenCalledWith("local", {
        providerId: prefilled ? "change2pro" : "OpenRouter",
        protocol: "responses",
        baseUrl,
        apiKey: "temporary-secret",
      });
      const picker = await screen.findByRole("dialog");
      await user.click(
        within(picker).getByRole("checkbox", { name: "new-chat" }),
      );
      await user.click(
        within(picker).getByRole("button", { name: "使用所选模型 (1)" }),
      );
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
      expect(screen.getByRole("region", { name: "模型" })).toHaveTextContent(
        "new-chat",
      );
      expect(updateProviderConnection).not.toHaveBeenCalled();
      expect(updateProviderSettings).not.toHaveBeenCalled();
      expect(createProviderConnection).not.toHaveBeenCalled();
      expect(fetchAvailableModels).not.toHaveBeenCalled();

      await user.click(fetchButton);
      const reopened = await screen.findByRole("dialog");
      expect(
        within(reopened).getByRole("checkbox", { name: /new-chat/ }),
      ).toBeChecked();
      await user.click(within(reopened).getByRole("button", { name: "取消" }));
      await user.click(screen.getByRole("button", { name: "保存" }));
      await waitFor(() =>
        expect(createProviderConnection).toHaveBeenCalledOnce(),
      );
      const call = createProviderConnection.mock.calls[0];
      expect(call).toBeDefined();
      if (!call) return;
      const [, createdPayload] = call;
      expect(createdPayload).toMatchObject({
        providerId: prefilled ? "change2pro" : "OpenRouter",
        newProvider: !prefilled,
        protocol: "responses",
        baseUrl,
        apiKey: "temporary-secret",
        models: ["new-chat"],
      });
      expect(createdPayload.connectionId).toBe(connectionId);
      expect(updateProviderSettings).not.toHaveBeenCalled();
      expect(
        await screen.findByRole("button", {
          name: prefilled ? /change2pro.*3 个连接/i : /OpenRouter.*1 个连接/i,
        }),
      ).toBeInTheDocument();
      expect(
        (await screen.findAllByRole("button", { name: /编辑连接/ })).length,
      ).toBeGreaterThan(0);
      expect(
        screen.getByRole("button", {
          name: prefilled ? /3 个连接/i : /2 个连接/i,
        }),
      ).toBeInTheDocument();
    },
  );

  it("preserves selected models after changing the preview key and saves the replacement key", async () => {
    createProviderConnection.mockImplementation(async () =>
      fetchProviderSettings(),
    );
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(await screen.findByRole("button", { name: "添加连接" }));
    const keyInput = screen.getByLabelText("API 密钥");
    await user.type(keyInput, "initial-key");
    const fetchButton = screen.getByRole("button", {
      name: "测试并拉取模型",
    });
    await user.click(fetchButton);
    const picker = await screen.findByRole("dialog");
    await user.click(
      within(picker).getByRole("checkbox", { name: "new-chat" }),
    );
    await user.click(
      within(picker).getByRole("button", { name: "使用所选模型 (1)" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    await user.clear(keyInput);
    await user.type(keyInput, "replacement-key");
    expect(screen.getByRole("region", { name: "模型" })).toHaveTextContent(
      "new-chat",
    );
    await user.click(fetchButton);
    expect(fetchModelsFromTemporaryConnection).toHaveBeenLastCalledWith(
      "local",
      {
        protocol: "responses",
        providerId: "change2pro",
        baseUrl: "https://api.example/v1",
        apiKey: "replacement-key",
      },
    );
    const reopened = await screen.findByRole("dialog");
    expect(
      within(reopened).getByRole("checkbox", { name: /new-chat/ }),
    ).toBeChecked();
    await user.click(within(reopened).getByRole("button", { name: "取消" }));
    expect(updateProviderSettings).not.toHaveBeenCalled();
    expect(updateProviderConnection).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(createProviderConnection).toHaveBeenCalledOnce(),
    );
    expect(createProviderConnection.mock.calls[0]?.[1]).toMatchObject({
      apiKey: "replacement-key",
      models: ["new-chat"],
    });
  });

  it("lets users correct temporary URL and key failures without creating a connection", async () => {
    fetchModelsFromTemporaryConnection
      .mockRejectedValueOnce(new Error("Invalid connection parameters."))
      .mockRejectedValueOnce(new Error("HTTP 401"));
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(await screen.findByRole("button", { name: /添加连接/i }));
    const baseUrl = screen.getByLabelText("基础 URL");
    await user.clear(baseUrl);
    await user.type(baseUrl, "preview.example.test");
    await user.type(screen.getByLabelText("API 密钥"), "wrong-key");
    const fetchButton = screen.getByRole("button", {
      name: "测试并拉取模型",
    });
    await user.click(fetchButton);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Invalid connection parameters.",
    );
    await user.clear(baseUrl);
    await user.type(baseUrl, "https://preview.example.test");
    await user.click(fetchButton);
    expect(await screen.findByRole("alert")).toHaveTextContent("HTTP 401");
    const apiKey = screen.getByLabelText("API 密钥");
    await user.clear(apiKey);
    await user.type(apiKey, "correct-key");
    await user.click(fetchButton);
    await screen.findByRole("dialog");
    expect(fetchModelsFromTemporaryConnection).toHaveBeenLastCalledWith(
      "local",
      {
        protocol: "responses",
        providerId: "change2pro",
        baseUrl: "https://preview.example.test",
        apiKey: "correct-key",
      },
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(updateProviderSettings).not.toHaveBeenCalled();
    expect(updateProviderConnection).not.toHaveBeenCalled();
  });

  it("requires nonblank preview fields", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(await screen.findByRole("button", { name: "添加供应商" }));
    await user.type(screen.getByLabelText("API 密钥"), "   ");
    expect(
      screen.getByRole("button", { name: "测试并拉取模型" }),
    ).toBeDisabled();
  });

  it("blocks a second submit while saving and reuses the same ID after a failed response", async () => {
    const settings = await fetchProviderSettings();
    let rejectFirst!: (error: Error) => void;
    createProviderConnection.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(await screen.findByRole("button", { name: /添加连接/i }));
    const systemId = screen.getByLabelText<HTMLInputElement>("系统连接 ID");
    const connectionId = systemId.value;
    const save = screen.getByRole("button", { name: "保存" });
    const form = save.closest("form");
    expect(form).not.toBeNull();
    if (!form) return;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(createProviderConnection).toHaveBeenCalledOnce();
    expect(save).toBeDisabled();
    await act(async () => rejectFirst(new Error("Fixture request failed")));
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "Fixture request failed",
    );
    expect(systemId).toHaveValue(connectionId);
    const created = { ...settings.providers[0], connectionId, models: [] };
    createProviderConnection.mockResolvedValueOnce({
      providers: [...settings.providers, created],
      connection: created,
    });
    await user.click(save);
    expect(createProviderConnection).toHaveBeenCalledTimes(2);
    expect(createProviderConnection.mock.calls[1]?.[1]).toEqual(
      createProviderConnection.mock.calls[0]?.[1],
    );
    expect(createProviderConnection.mock.calls[1]?.[1]).toMatchObject({
      connectionId,
      models: [],
    });
    await user.click(
      within(
        screen.getByRole("article", { name: `连接 ${connectionId}` }),
      ).getByRole("button", { name: /编辑连接/ }),
    );
    expect(screen.getByLabelText("系统连接 ID")).toHaveValue(connectionId);
  });

  it("renames an old connection without changing its system or provider ID", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 chat-responses" }),
    );
    const systemId = screen.getByLabelText("系统连接 ID");
    expect(systemId).toHaveValue("chat-responses");
    expect(systemId).toHaveAttribute("readonly");
    expect(screen.getByLabelText("供应商 ID")).toHaveValue("change2pro");
    expect(screen.getByLabelText("供应商 ID")).toHaveAttribute("readonly");
    expect(
      screen.queryByLabelText("Display name (optional)"),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(updateProviderSettings).toHaveBeenCalledWith("local", [
      expect.objectContaining({
        connectionId: "chat-responses",
      }),
    ]);
    expect(updateProviderSettings.mock.calls[0]?.[1][0]).not.toHaveProperty(
      "providerId",
    );
    expect(createProviderConnection).not.toHaveBeenCalled();
  });

  it("preselects current models on each fetch and saves only the final selection", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 chat-responses" }),
    );
    await user.click(screen.getByText("高级选项：手动编辑模型"));
    const models = screen.getByRole("textbox", { name: "模型 ID" });
    await user.type(models, ", manually-entered");
    const baseUrl = screen.getByLabelText("基础 URL");
    await user.clear(baseUrl);
    await user.type(baseUrl, "https://unsaved.example/v1");
    await user.type(
      screen.getByLabelText("API 密钥"),
      "unsaved-replacement-key",
    );
    await user.click(screen.getByRole("button", { name: "拉取模型" }));
    expect(fetchAvailableModels).toHaveBeenCalledWith("local", {
      connectionId: "chat-responses",
    });
    expect(fetchModelsFromTemporaryConnection).not.toHaveBeenCalled();
    const picker = await screen.findByRole("dialog", {
      name: "选择要导入的模型",
    });
    expect(within(picker).getByText("chat-responses")).toBeInTheDocument();
    expect(
      within(picker).getByRole("checkbox", { name: /gpt-6-sol/ }),
    ).toBeChecked();
    await user.click(
      within(picker).getByRole("checkbox", { name: /gpt-6-sol/ }),
    );
    await user.click(screen.getByRole("checkbox", { name: "new-chat" }));
    await user.click(screen.getByRole("tab", { name: "图像模型 (1)" }));
    await user.click(screen.getByRole("checkbox", { name: "flux-pro" }));
    await user.click(screen.getByRole("button", { name: "导入并保存 (2)" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(updateProviderConnection).toHaveBeenCalledWith(
      "local",
      "chat-responses",
      { models: ["new-chat", "flux-pro"] },
    );
    expect(models).toHaveValue("new-chat, flux-pro");
    expect(baseUrl).toHaveValue("https://unsaved.example/v1");
    expect(
      within(screen.getByRole("region", { name: "模型" })).getByRole("list", {
        name: "图像模型",
      }),
    ).toHaveTextContent("flux-pro");
    expect(updateProviderSettings).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "拉取模型" }));
    const reopenedPicker = await screen.findByRole("dialog");
    expect(
      within(reopenedPicker).getByRole("checkbox", { name: /gpt-6-sol/ }),
    ).not.toBeChecked();
    expect(
      within(reopenedPicker).getByRole("checkbox", { name: /new-chat/ }),
    ).toBeChecked();
    await user.click(screen.getByRole("tab", { name: "图像模型 (1)" }));
    expect(
      within(reopenedPicker).getByRole("checkbox", { name: /flux-pro/ }),
    ).toBeChecked();
    await user.click(
      within(reopenedPicker).getByRole("button", { name: "取消" }),
    );
    await user.click(screen.getByRole("button", { name: "取消" }));
    const updated = within(
      screen.getByRole("article", { name: "连接 chat-responses" }),
    );
    expect(updated.getByText("new-chat")).toBeVisible();
    expect(updated.getByText("flux-pro")).toBeVisible();
  });

  it("scopes discovery to another connection of the same provider", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 image-openai" }),
    );
    await user.click(screen.getByRole("button", { name: "拉取模型" }));
    expect(fetchAvailableModels).toHaveBeenCalledWith("local", {
      connectionId: "image-openai",
    });
    const picker = await screen.findByRole("dialog");
    expect(within(picker).getByText("image-openai")).toBeInTheDocument();
  });

  it("updates categories while editing and only persists clearing on Save", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 chat-responses" }),
    );
    await user.click(screen.getByText("高级选项：手动编辑模型"));
    await user.type(
      screen.getByRole("textbox", { name: "模型 ID" }),
      ", nano-banana-2.1, sora-turbo, custom-model-123",
    );
    const models = screen.getByRole("region", { name: "模型" });
    expect(
      within(models).getByRole("heading", { name: "对话模型 (2)" }),
    ).toBeInTheDocument();
    expect(
      within(models).getByRole("list", { name: "图像模型" }),
    ).toHaveTextContent("nano-banana-2.1");
    expect(
      within(models).getByRole("list", { name: "视频模型" }),
    ).toHaveTextContent("sora-turbo");
    await user.click(screen.getByRole("button", { name: "清除全部模型" }));
    expect(screen.getByRole("textbox", { name: "模型 ID" })).toHaveValue("");
    expect(screen.getByText(/尚未配置模型/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清除全部模型" })).toBeDisabled();
    expect(updateProviderSettings).not.toHaveBeenCalled();
    expect(updateProviderConnection).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(updateProviderSettings).toHaveBeenCalledOnce());
    expect(updateProviderSettings.mock.calls[0]?.[1][0]).toMatchObject({
      connectionId: "chat-responses",
      models: [],
    });
  });

  it("shows fetching state and prevents duplicate requests", async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => {};
    fetchAvailableModels.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 chat-responses" }),
    );
    await user.click(screen.getByRole("button", { name: "拉取模型" }));
    expect(screen.getByRole("button", { name: "正在拉取…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    await act(async () =>
      finish({
        total: 0,
        models: { chat: [], image: [], video: [] },
        raw: [],
        failures: [],
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "No models found",
    );
    expect(screen.getByRole("button", { name: "拉取模型" })).toBeEnabled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes with Escape or the backdrop and returns focus to 拉取模型", async () => {
    const user = userEvent.setup();
    const { baseElement } = render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 chat-responses" }),
    );
    const fetchButton = screen.getByRole("button", { name: "拉取模型" });
    await user.click(fetchButton);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(fetchButton).toHaveFocus();
    });

    await user.click(fetchButton);
    await screen.findByRole("dialog");
    const backdrop = baseElement.querySelector<HTMLElement>(
      '[data-slot="dialog-overlay"]',
    );
    expect(backdrop).not.toBeNull();
    if (backdrop) await user.click(backdrop);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(updateProviderConnection).not.toHaveBeenCalled();
  });

  it("disables fetching for a saved connection without a key", async () => {
    const settings = await fetchProviderSettings();
    settings.providers[0].hasKey = false;
    settings.providers[0].keyPreview = "";
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 chat-responses" }),
    );
    expect(screen.getByRole("button", { name: "拉取模型" })).toBeDisabled();
    expect(fetchAvailableModels).not.toHaveBeenCalled();
  });

  it("disables fetching when the saved key has been cleared", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 chat-responses" }),
    );
    expect(screen.getByRole("button", { name: "拉取模型" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "清除 API 密钥" }));
    expect(screen.getByRole("button", { name: "拉取模型" })).toBeDisabled();
    expect(fetchAvailableModels).not.toHaveBeenCalled();
  });

  it("shows fetch errors and allows retrying", async () => {
    const user = userEvent.setup();
    fetchAvailableModels.mockRejectedValueOnce(
      new Error("Request timed out after 10 seconds."),
    );
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 chat-responses" }),
    );
    await user.click(screen.getByRole("button", { name: "拉取模型" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("timed out");
    expect(showToast).toHaveBeenCalledWith(
      "Request timed out after 10 seconds.",
    );
    await user.click(screen.getByRole("button", { name: "拉取模型" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the picker and selection when saving fails", async () => {
    const user = userEvent.setup();
    updateProviderConnection.mockRejectedValueOnce(new Error("无法保存模型。"));
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: "编辑连接 chat-responses" }),
    );
    await user.click(screen.getByRole("button", { name: "拉取模型" }));
    expect(
      await screen.findByRole("checkbox", { name: /gpt-6-sol/ }),
    ).toBeChecked();
    await user.click(screen.getByRole("button", { name: "导入并保存 (1)" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "无法保存模型。",
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /gpt-6-sol/ })).toBeChecked();
    expect(
      screen.getByRole("button", { name: "导入并保存 (1)" }),
    ).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "导入并保存 (1)" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(updateProviderConnection).toHaveBeenCalledTimes(2);
    expect(updateProviderConnection).toHaveBeenLastCalledWith(
      "local",
      "chat-responses",
      { models: ["gpt-6-sol"] },
    );
  });
  it("searches the local video catalog without fetching upstream models", async () => {
    const user = userEvent.setup();
    render(<ProviderSection />);
    await user.click(
      await screen.findByRole("button", { name: /ZHENZHEN 未配置/ }),
    );
    await user.click(screen.getByRole("button", { name: "选择内置视频型号" }));
    await user.click(screen.getByRole("tab", { name: "视频模型 (149)" }));
    await user.type(screen.getByRole("textbox", { name: "搜索模型" }), "Topaz");
    expect(
      screen.getByRole("checkbox", { name: "Topaz-Upscale-LowPirce" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "kling-v4-omni" }),
    ).not.toBeInTheDocument();
    expect(fetchAvailableModels).not.toHaveBeenCalled();
    expect(fetchModelsFromTemporaryConnection).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("checkbox", { name: "Topaz-Upscale-LowPirce" }),
    );
    await user.click(screen.getByRole("button", { name: /使用所选模型/ }));
    expect(screen.getByText("Topaz-Upscale-LowPirce")).toBeInTheDocument();
    expect(
      screen.getByText("zhenzhen-image-g-v2.6-sunburst"),
    ).toBeInTheDocument();
  });
});

it("filters providers and reports proxy status without an inline banner", async () => {
  fetchProviderSettings.mockResolvedValue({
    builtinProviderIds: ["deepseek", "ZHENZHEN"],
    providers: [],
    globalProxy: { enabled: true },
  });
  const reportProxy = vi.fn();
  const user = userEvent.setup();
  render(<ProviderSection onGlobalProxyChange={reportProxy} />);
  const search = screen.getByRole("searchbox", { name: "搜索供应商" });
  expect(search).toHaveAttribute("type", "search");
  expect(search).toHaveAttribute("autocomplete", "off");
  expect(search).toHaveAttribute("name", "provider-search");
  expect(search).toHaveAttribute("spellcheck", "false");
  expect(search).toHaveAttribute("data-1p-ignore");
  expect(search).toHaveAttribute("data-lpignore", "true");
  expect(await screen.findByRole("button", { name: /DeepSeek/ })).toBeVisible();
  await user.type(search, "zhen");
  expect(screen.queryByRole("button", { name: /DeepSeek/ })).toBeNull();
  expect(screen.getByRole("button", { name: /ZHENZHEN/ })).toBeVisible();
  await user.type(search, "-no-matching-provider");
  expect(screen.getByRole("status")).toHaveTextContent("未找到匹配的供应商");
  expect(screen.queryByRole("button", { name: /ZHENZHEN/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "清空搜索" }));
  expect(search).toHaveValue("");
  expect(search).toHaveFocus();
  expect(screen.queryByText("未找到匹配的供应商")).toBeNull();
  expect(screen.getByRole("button", { name: /ZHENZHEN/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /DeepSeek/ })).toBeVisible();
  expect(screen.queryByRole("switch", { name: "启用全局代理" })).toBeNull();
  expect(screen.queryByText("全局代理已启用")).toBeNull();
  expect(reportProxy).toHaveBeenCalledWith(true);
});

it("previews five models, expands the remainder and copies the stable connection ID", async () => {
  const user = userEvent.setup();
  const models = [
    "model-1",
    "model-2",
    "model-3",
    "model-4",
    "model-5",
    "model-6",
  ];
  fetchProviderSettings.mockResolvedValue({
    builtinProviderIds: [],
    providers: [
      {
        connectionId: "conn-21dd20e7-d611-428a-8c9e-7105c1812f6c",
        providerId: "studio",
        protocol: "responses",
        baseUrl: "https://example.test/v1",
        capabilities: ["chat"],
        models,
        enabled: true,
        hasKey: true,
        keyPreview: "sk-***",
      },
    ],
  });
  render(<ProviderSection />);
  await user.click(await screen.findByRole("button", { name: /studio/ }));
  const card = within(
    await screen.findByRole("article", {
      name: "连接 conn-21dd20e7-d611-428a-8c9e-7105c1812f6c",
    }),
  );
  expect(
    card.getByRole("heading", {
      name: "conn-21dd20e7-d611-428a-8c9e-7105c1812f6c",
    }),
  ).toHaveTextContent("对话接口（Responses）");
  const more = card.getByRole("button", { name: "+1 个模型" });
  expect(more).toHaveAttribute("aria-expanded", "false");
  expect(card.queryByText("model-6")).toBeNull();
  await user.click(more);
  expect(card.getByText("model-6")).toBeVisible();
  expect(card.getByRole("button", { name: "收起" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  const copy = card.getByRole("button", {
    name: "复制连接 ID conn-21dd20e7-d611-428a-8c9e-7105c1812f6c",
  });
  expect(copy).toHaveTextContent("#21dd20e7");
  expect(copy).toHaveAttribute(
    "title",
    "conn-21dd20e7-d611-428a-8c9e-7105c1812f6c",
  );
  await user.click(copy);
  expect(await card.findByText("已复制")).toBeVisible();
  expect(await navigator.clipboard.readText()).toBe(
    "conn-21dd20e7-d611-428a-8c9e-7105c1812f6c",
  );
});

it("offers per-connection proxy controls and reveals saved credential removal for custom mode", async () => {
  const user = userEvent.setup();
  fetchProviderSettings.mockResolvedValue({
    builtinProviderIds: [],
    providers: [
      {
        connectionId: "conn-proxy",
        providerId: "studio",
        protocol: "responses",
        baseUrl: "https://example.test/v1",
        capabilities: ["chat"],
        models: [],
        enabled: true,
        hasKey: true,
        keyPreview: "sk-***",
        proxy: {
          mode: "custom",
          hasAuth: true,
          displayUrl: "http://***@proxy.test:80",
        },
      },
    ],
  });
  render(<ProviderSection />);
  await user.click(await screen.findByRole("button", { name: /studio/ }));
  await user.click(screen.getByRole("button", { name: "编辑连接 conn-proxy" }));
  const strategy = within(screen.getByRole("group", { name: "代理策略" }));
  expect(strategy.getByRole("button", { name: "单独代理" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    screen.getByRole("switch", { name: "清除已保存代理凭据" }),
  ).toBeVisible();
  await user.click(strategy.getByRole("button", { name: "强制直连" }));
  expect(screen.queryByRole("textbox", { name: "单独代理地址" })).toBeNull();
  await user.click(strategy.getByRole("button", { name: "跟随全局" }));
  expect(strategy.getByRole("button", { name: "跟随全局" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(strategy.getByRole("button", { name: "单独代理" }));
  expect(screen.getByRole("textbox", { name: "单独代理地址" })).toBeVisible();
});
