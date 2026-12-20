// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { ProxySection } from "@/components/proxy-section";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  fetchProviderSettings: vi.fn(),
  updateGlobalProxy: vi.fn(),
}));
vi.mock("@/lib/provider-settings-api", () => api);

beforeEach(() => {
  vi.resetAllMocks();
  api.fetchProviderSettings.mockResolvedValue({
    globalProxy: { enabled: false, managed: false },
    envProxyLabel: "http://127.0.0.1:7897",
  });
  api.updateGlobalProxy.mockResolvedValue({
    globalProxy: { enabled: true, managed: true },
  });
});
afterEach(cleanup);

it("saves an enabled global proxy and links back to the provider section", async () => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  render(<ProxySection onNavigateTab={navigate} />);
  await screen.findByText(/检测到进程环境变量代理/);
  expect(
    screen.getByText("访问 Zora 本地服务与素材始终强制直连。"),
  ).toBeVisible();
  await user.click(screen.getByRole("switch", { name: "启用全局代理" }));
  await user.type(
    screen.getByRole("textbox", { name: "全局代理地址" }),
    "http://127.0.0.1:7897",
  );
  await user.click(screen.getByRole("button", { name: "保存代理设置" }));
  expect(api.updateGlobalProxy).toHaveBeenCalledWith("local", {
    enabled: true,
    url: "http://127.0.0.1:7897",
  });
  await user.click(screen.getByRole("button", { name: "前往供应商连接" }));
  expect(navigate).toHaveBeenCalledWith("providers");
});

it("redacts saved credentials and sends only the clear flag when requested", async () => {
  const user = userEvent.setup();
  api.fetchProviderSettings.mockResolvedValue({
    globalProxy: {
      enabled: true,
      hasAuth: true,
      displayUrl: "http://***@proxy.test:80",
      url: "http://secret@proxy.test:80",
    },
  });
  render(<ProxySection />);
  const clear = await screen.findByRole("switch", {
    name: "清除已保存代理凭据",
  });
  expect(screen.getByRole("textbox", { name: "全局代理地址" })).toHaveValue("");
  expect(screen.getByPlaceholderText("http://***@proxy.test:80")).toBeVisible();
  await user.click(clear);
  await user.click(screen.getByRole("button", { name: "保存代理设置" }));
  expect(api.updateGlobalProxy).toHaveBeenCalledWith("local", {
    enabled: true,
    clearAuth: true,
  });
});

it("retries failed reads and reports unsuccessful saves", async () => {
  const user = userEvent.setup();
  api.fetchProviderSettings.mockRejectedValueOnce(new Error("读取失败"));
  api.updateGlobalProxy.mockRejectedValueOnce(new Error("保存失败"));
  render(<ProxySection />);
  expect(await screen.findByRole("alert")).toHaveTextContent("读取失败");
  await user.click(screen.getByRole("button", { name: "重试" }));
  const save = screen.getByRole("button", { name: "保存代理设置" });
  await waitFor(() => expect(save).toBeEnabled());
  await user.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
});
