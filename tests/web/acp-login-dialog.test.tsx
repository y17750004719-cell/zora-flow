import { AcpLoginDialog } from "@/components/settings/provider-accounts/acp-login-dialog";
import {
  closeAcpAuth,
  openAcpAuth,
  startAcpAuth,
} from "@/lib/agent-center-api";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/agent-center-api", () => ({
  openAcpAuth: vi.fn(),
  closeAcpAuth: vi.fn(async () => ({})),
  startAcpAuth: vi.fn(),
  getAcpAuth: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("offers advertised terminal commands and refreshes after external login", async () => {
  vi.mocked(openAcpAuth).mockResolvedValue({
    id: "fixture",
    methods: [
      {
        id: "terminal",
        name: "终端登录",
        terminalCommand: "'fixture' 'login'",
      },
    ],
  });
  const onClose = vi.fn();
  const onComplete = vi.fn();
  render(
    <AcpLoginDialog
      token="fixture"
      provider="demo"
      onClose={onClose}
      onComplete={onComplete}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "终端登录" }));
  expect(screen.getByText("'fixture' 'login'")).toBeTruthy();
  expect(startAcpAuth).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "我已完成登录 · 重新检测" }),
  );
  expect(onComplete).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
  cleanup();
  await waitFor(() =>
    expect(closeAcpAuth).toHaveBeenCalledWith("fixture", "fixture"),
  );
});
