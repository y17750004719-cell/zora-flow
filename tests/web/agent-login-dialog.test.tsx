import { AgentLoginDialog } from "@/components/settings/provider-accounts/agent-login-dialog";
import {
  cancelAccountLogin,
  startAccountLogin,
} from "@/lib/provider-accounts-api";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/provider-accounts-api", () => ({
  startAccountLogin: vi.fn(),
  fetchAccountLogin: vi.fn(),
  cancelAccountLogin: vi.fn(async () => ({})),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("starts device login and cancels the pending session on close", async () => {
  vi.mocked(startAccountLogin).mockResolvedValue({
    id: "login-1",
    agentId: "codex",
    accountId: "acc_test",
    status: "pending",
    verificationUrl: "https://example.test/device",
    userCode: "ABCD",
  });
  const onClose = vi.fn();
  render(
    <AgentLoginDialog
      token="fixture"
      provider="codex"
      account="acc_test"
      onClose={onClose}
      onComplete={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "登录方式" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "设备代码" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("menuitemradio", { name: "设备代码" }),
    ).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "开始登录" }));
  await screen.findByText(/设备代码/);
  expect(startAccountLogin).toHaveBeenCalledWith(
    "fixture",
    "codex",
    "acc_test",
    "chatgptDeviceCode",
    undefined,
  );
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  await waitFor(() =>
    expect(cancelAccountLogin).toHaveBeenCalledWith("fixture", "login-1"),
  );
  expect(onClose).toHaveBeenCalledOnce();
});
it("does not start an API key login with an empty key", () => {
  render(
    <AgentLoginDialog
      token="fixture"
      provider="claude"
      account="acc_test"
      onClose={vi.fn()}
      onComplete={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "登录方式" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "API Key" }));
  expect(screen.getByRole("button", { name: "开始登录" })).toHaveProperty(
    "disabled",
    true,
  );
});
