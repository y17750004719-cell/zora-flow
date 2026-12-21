// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { WebSearchSettingsSection } from "@/components/settings/web-search-settings-section";
import type { ProviderSettingsConnection } from "@/lib/provider-settings-api";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  fetchProviderSettings: vi.fn(),
  createProviderConnection: vi.fn(),
  updateProviderSettings: vi.fn(),
  deleteProviderConnection: vi.fn(),
  testProviderConnection: vi.fn(),
}));
vi.mock("@/lib/provider-settings-api", () => api);

const legacy: ProviderSettingsConnection = {
  providerId: "manual-search",
  connectionId: "manual-serper",
  protocol: "image-search",
  capabilities: ["search"],
  models: [],
  baseUrl: "https://relay.example.test",
  imageSearchConfig: { engine: "serper", priority: 47, safeSearch: "moderate" },
  enabled: true,
  hasKey: true,
  keyPreview: "fi***re",
};
const deepSeek = {
  ...legacy,
  providerId: "deepseek",
  connectionId: "deepseek-official",
  protocol: "chat-completions",
  isBuiltin: true,
  webToolsEnabled: true,
};
const newTavily = {
  ...legacy,
  providerId: "image-search",
  connectionId: "tavily",
  baseUrl: "https://api.tavily.com",
  imageSearchConfig: {
    engine: "tavily",
    priority: 100,
    safeSearch: "moderate",
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  api.fetchProviderSettings.mockResolvedValue({
    providers: [legacy, deepSeek],
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows two official sources, correct signup links, and DeepSeek navigation", async () => {
  const onOpenDeepSeek = vi.fn();
  const user = userEvent.setup();
  render(<WebSearchSettingsSection onOpenDeepSeek={onOpenDeepSeek} />);
  expect(await screen.findByText("1 / 2 已启用")).toBeVisible();
  for (const [name, label, href] of [
    ["Serper", "前往 Serper 获取 Key", "https://serper.dev"],
    ["Tavily", "前往 Tavily 获取 Key", "https://app.tavily.com"],
  ] as const) {
    await user.click(screen.getByRole("button", { name: new RegExp(name) }));
    const link = screen.getByRole("link", { name: label });
    expect(link).toHaveAttribute("href", href);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  }
  const key = screen.getByLabelText("API 密钥");
  expect(key).toHaveAttribute("autocomplete", "new-password");
  expect(key).toHaveAttribute("data-1p-ignore");
  expect(key).toHaveAttribute("data-lpignore", "true");
  await user.click(screen.getByRole("button", { name: "显示 API 密钥" }));
  expect(key).toHaveAttribute("type", "text");
  expect(screen.getByText("免密钥 · 已默认启用")).toBeVisible();
  expect(screen.getByText("已开启网页搜索")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /前往 DeepSeek 配置/ }));
  expect(onOpenDeepSeek).toHaveBeenCalledOnce();
});

it.each([
  [true, "已配置密钥未开启搜索"],
  [false, "未配置"],
])(
  "reports DeepSeek state when hasKey=%s and web tools are off",
  async (hasKey, status) => {
    api.fetchProviderSettings.mockResolvedValue({
      providers: [{ ...deepSeek, hasKey, webToolsEnabled: false }],
    });
    render(<WebSearchSettingsSection onOpenDeepSeek={vi.fn()} />);
    expect(await screen.findByText(status)).toBeVisible();
  },
);

it("tests and creates new search sources with canonical identifiers", async () => {
  const user = userEvent.setup();
  api.createProviderConnection.mockResolvedValue({
    providers: [legacy, newTavily],
  });
  api.testProviderConnection.mockResolvedValue({
    ok: true,
    latencyMs: 12,
    message: "测试完成",
  });
  render(<WebSearchSettingsSection onOpenDeepSeek={vi.fn()} />);
  await screen.findByLabelText("API 密钥");
  await user.click(screen.getByRole("button", { name: /Tavily/ }));
  await user.type(screen.getByLabelText("API 密钥"), "fixture-key");
  await user.click(screen.getByRole("button", { name: "测试连接" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "连接成功 · 12 ms",
  );
  expect(api.testProviderConnection).toHaveBeenCalledWith(
    "local",
    expect.objectContaining({
      connectionId: "tavily",
      providerId: "image-search",
      newProvider: true,
    }),
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByText("2 / 2 已启用")).toBeVisible();
  expect(api.createProviderConnection).toHaveBeenCalledWith(
    "local",
    expect.objectContaining({
      providerId: "image-search",
      connectionId: "tavily",
      protocol: "image-search",
      capabilities: ["search"],
      models: [],
      enabled: true,
      apiKey: "fixture-key",
    }),
  );
});

it("claims the old connection, preserves its custom priority, and saves inspector changes", async () => {
  const user = userEvent.setup();
  const savedConfig = {
    ...legacy,
    baseUrl: "https://google.serper.dev",
    proxy: { mode: "custom", url: "http://127.0.0.1:8888" },
    enabled: false,
  };
  api.updateProviderSettings.mockResolvedValueOnce({
    providers: [savedConfig],
  });
  api.updateProviderSettings.mockResolvedValueOnce({
    providers: [{ ...savedConfig, enabled: true }],
  });
  render(<WebSearchSettingsSection onOpenDeepSeek={vi.fn()} />);
  const enabled = await screen.findByRole("switch", { name: "启用" });
  expect(enabled).toBeChecked();
  expect(screen.getByText("47")).toBeVisible();
  const baseUrl = screen.getByLabelText("基础 URL");
  expect(baseUrl).not.toBeVisible();
  await user.click(screen.getByText("高级设置（自定义 Base URL）"));
  expect(baseUrl).toBeVisible();
  expect(baseUrl).toHaveValue(legacy.baseUrl);
  await user.click(screen.getByRole("button", { name: "恢复默认" }));
  expect(baseUrl).toHaveValue("https://google.serper.dev");
  await user.click(screen.getByText("强制直连"));
  expect(screen.queryByLabelText("单独代理地址")).toBeNull();
  await user.click(screen.getByText("单独代理"));
  await user.type(
    screen.getByLabelText("单独代理地址"),
    "http://127.0.0.1:8888",
  );
  await user.click(screen.getByText("跟随全局"));
  expect(screen.queryByLabelText("单独代理地址")).toBeNull();
  await user.click(screen.getByText("单独代理"));
  expect(screen.getByLabelText("单独代理地址")).toHaveValue(
    "http://127.0.0.1:8888",
  );
  await user.click(screen.getByText("严格"));
  await user.type(screen.getByLabelText("API 密钥"), "replacement-key");
  await user.click(enabled);
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByText("0 / 2 已启用")).toBeVisible();
  expect(api.updateProviderSettings).toHaveBeenNthCalledWith(1, "local", [
    expect.objectContaining({
      connectionId: legacy.connectionId,
      protocol: "image-search",
      baseUrl: "https://google.serper.dev",
      enabled: false,
      proxy: { mode: "custom", url: "http://127.0.0.1:8888" },
      apiKey: "replacement-key",
      imageSearchConfig: {
        engine: "serper",
        priority: 47,
        safeSearch: "strict",
      },
    }),
  ]);
  await user.click(enabled);
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByText("1 / 2 已启用")).toBeVisible();
  expect(api.updateProviderSettings).toHaveBeenNthCalledWith(2, "local", [
    expect.objectContaining({ enabled: true }),
  ]);
  expect(api.createProviderConnection).not.toHaveBeenCalled();
});

it("clears a saved connection only after the project dialog confirms", async () => {
  const user = userEvent.setup();
  const nativeConfirm = vi.spyOn(window, "confirm");
  api.deleteProviderConnection.mockResolvedValue({ providers: [] });
  render(<WebSearchSettingsSection onOpenDeepSeek={vi.fn()} />);
  const clear = await screen.findByRole("button", { name: "清除配置" });
  await user.click(clear);
  let dialog = await screen.findByRole("dialog", { name: "清除搜索配置" });
  await user.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(api.deleteProviderConnection).not.toHaveBeenCalled();
  await user.click(clear);
  dialog = await screen.findByRole("dialog", { name: "清除搜索配置" });
  await user.click(within(dialog).getByRole("button", { name: "清除" }));
  expect(await screen.findByText("0 / 2 已启用")).toBeVisible();
  expect(api.deleteProviderConnection).toHaveBeenCalledWith(
    "local",
    legacy.connectionId,
  );
  expect(nativeConfirm).not.toHaveBeenCalled();
});
