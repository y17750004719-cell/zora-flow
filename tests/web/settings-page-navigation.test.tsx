// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import SettingsPage from "@/app/(workspace)/settings/page";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const params = vi.hoisted(() => ({ current: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => params.current }));
vi.mock("@/lib/server-api", () => ({
  fetchViewer: async () => ({
    profile: { displayName: "测试", email: "fixture@example.test" },
  }),
  fetchWorkspaceSettings: async () => ({ settings: { defaultModel: "test" } }),
  fetchModels: async () => ({ models: [] }),
  updateProfile: vi.fn(),
  updateWorkspaceSettings: vi.fn(),
}));
vi.mock("@/components/profile-section", () => ({ ProfileSection: () => null }));
vi.mock("@/components/settings/agent-center/agent-center-section", () => ({
  AgentCenterSection: () => null,
}));
vi.mock(
  "@/components/settings/provider-accounts/provider-accounts-section",
  () => ({ ProviderAccountsSection: () => null }),
);
vi.mock("@/components/bot/zora-bot-settings-section", () => ({
  ZoraBotSettingsSection: () => null,
}));
vi.mock("@/components/provider-section", () => ({
  ProviderSection: ({
    onGlobalProxyChange,
    initialSelectedProviderId,
  }: {
    onGlobalProxyChange: (enabled: boolean) => void;
    initialSelectedProviderId?: string;
  }) => (
    <>
      {initialSelectedProviderId && <p>{initialSelectedProviderId}</p>}
      <button type="button" onClick={() => onGlobalProxyChange(true)}>
        报告已启用
      </button>
    </>
  ),
}));
vi.mock(import("@/lib/provider-settings-api"), async (importOriginal) => ({
  ...(await importOriginal()),
  fetchProviderSettings: async () => ({
    providers: [],
    builtinProviderIds: [],
    globalProxy: { enabled: true, managed: true },
  }),
  createProviderConnection: vi.fn(),
  updateProviderSettings: vi.fn(),
  deleteProviderConnection: vi.fn(),
  testProviderConnection: vi.fn(),
}));
vi.mock("@/components/generation-models-section", () => ({
  GenerationModelsSection: () => null,
}));
vi.mock("@/components/plugins-section", () => ({ PluginsSection: () => null }));
vi.mock("@/components/proxy-section", () => ({
  ProxySection: ({
    onNavigateTab,
    onGlobalProxyChange,
  }: {
    onNavigateTab: (tab: "providers") => void;
    onGlobalProxyChange: (enabled: boolean) => void;
  }) => (
    <>
      <p>代理表单</p>
      <button
        type="button"
        onClick={() => {
          onGlobalProxyChange(false);
          onNavigateTab("providers");
        }}
      >
        保存并返回
      </button>
    </>
  ),
}));
vi.mock("@/components/image-tools-section", () => ({
  ImageToolsSection: ({ action }: { action: string }) => <p>{action}</p>,
}));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

it.each([
  ["profile", "个人资料"],
  ["agent", "Zora 助手"],
  ["agents", "智能体"],
  ["provider-accounts", "AI 提供商账户"],
  ["providers", "供应商连接"],
  ["models", "模型目录"],
  ["tools", "图片工具"],
  ["design-apps", "设计应用"],
  ["plugins", "扩展插件"],
  ["search", "联网搜索"],
  ["proxy", "网络代理"],
  ["invalid", "个人资料"],
])("opens the section for tab=%s", async (tab, label) => {
  params.current = new URLSearchParams({ tab });
  render(<SettingsPage />);
  const nav = await screen.findByRole("navigation", { name: "设置分区" });
  expect(within(nav).getAllByRole("button")).toHaveLength(11);
  for (const group of ["通用", "模型与能力", "网络"])
    expect(within(nav).getByText(group)).toBeInTheDocument();
  expect(within(nav).getByRole("button", { name: label })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByRole("heading", { level: 1, name: label })).toBeVisible();
});

it("preserves the tools action deep link and responds to internal and external navigation", async () => {
  window.history.replaceState(null, "", "/settings?tab=tools&action=upscale");
  params.current = new URLSearchParams(window.location.search);
  const { rerender } = render(<SettingsPage />);
  expect(await screen.findByText("upscale")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "网络代理" }));
  expect(screen.getByText("代理表单")).toBeVisible();
  expect(window.location.search).toBe("?tab=proxy");
  params.current = new URLSearchParams("tab=providers");
  rerender(<SettingsPage />);
  expect(
    screen.getByRole("heading", { level: 1, name: "供应商连接" }),
  ).toBeVisible();
});

it("navigates to proxy from the header badge and reflects saved status on return", async () => {
  params.current = new URLSearchParams("tab=providers");
  render(<SettingsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "报告已启用" }));
  const header = screen
    .getByRole("heading", { name: "供应商连接", level: 1 })
    .closest("header");
  if (!header) throw new Error("Settings header missing");
  fireEvent.click(
    within(header).getByRole("button", { name: "全局代理已启用" }),
  );
  expect(window.location.search).toBe("?tab=proxy");
  expect(screen.getByText("代理表单")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "保存并返回" }));
  expect(window.location.search).toBe("?tab=providers");
  expect(screen.getByRole("button", { name: "全局代理未启用" })).toBeVisible();
});

it("reports the global proxy and opens the DeepSeek provider from search", async () => {
  params.current = new URLSearchParams({ tab: "search" });
  render(<SettingsPage />);
  expect(
    await screen.findByRole("button", { name: "全局代理已启用" }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /前往 DeepSeek 配置/ }));
  expect(
    screen.getByRole("heading", { level: 1, name: "供应商连接" }),
  ).toBeVisible();
  expect(screen.getByText("builtin:deepseek")).toBeVisible();
  expect(window.location.search).toBe("?tab=providers");
  fireEvent.click(screen.getByRole("button", { name: "联网搜索" }));
  expect(window.location.search).toBe("?tab=search");
  fireEvent.click(
    await screen.findByRole("button", { name: "全局代理已启用" }),
  );
  expect(
    screen.getByRole("heading", { level: 1, name: "网络代理" }),
  ).toBeVisible();
});
