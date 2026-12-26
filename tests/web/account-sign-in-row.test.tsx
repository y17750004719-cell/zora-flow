import "@testing-library/jest-dom/vitest";
import { AccountSignInRow } from "@/components/settings/provider-accounts/account-sign-in-row";
import {
  cancelAccountLogin,
  fetchAccountLogin,
  startAddAccountSession,
} from "@/lib/provider-accounts-api";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/provider-accounts-api", () => ({
  startAddAccountSession: vi.fn(),
  fetchAccountLogin: vi.fn(),
  cancelAccountLogin: vi.fn(async () => ({ ok: true })),
}));

const openSpy = vi.fn();
const writeTextSpy = vi.fn(async () => {});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("open", openSpy);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: writeTextSpy },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("auto-starts staged OAuth login, opens browser link, copies link, and cancels cleanly", async () => {
  vi.mocked(startAddAccountSession).mockResolvedValue({
    id: "staged-1",
    agentId: "codex",
    status: "pending",
    authUrl: "https://chatgpt.com/auth/staged-1",
  });
  const onCancel = vi.fn();
  const onCompleted = vi.fn();

  render(
    <AccountSignInRow
      token="fixture"
      provider="codex"
      onCompleted={onCompleted}
      onCancel={onCancel}
    />,
  );

  await screen.findByText("https://chatgpt.com/auth/staged-1");
  expect(startAddAccountSession).toHaveBeenCalledWith(
    "fixture",
    "codex",
    "chatgpt",
    undefined,
  );
  expect(openSpy).toHaveBeenCalledWith(
    "https://chatgpt.com/auth/staged-1",
    "_blank",
    "noopener,noreferrer",
  );
  expect(screen.getByText("授权完成后将自动添加账户")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "复制链接" }));
  expect(writeTextSpy).toHaveBeenCalledWith(
    "https://chatgpt.com/auth/staged-1",
  );

  fireEvent.click(screen.getByRole("button", { name: "打开链接" }));
  expect(openSpy).toHaveBeenCalledTimes(2);

  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() =>
    expect(cancelAccountLogin).toHaveBeenCalledWith("fixture", "staged-1"),
  );
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onCompleted).not.toHaveBeenCalled();
});

it("switches between device code and API key methods and completes staged addition", async () => {
  vi.mocked(startAddAccountSession)
    .mockResolvedValueOnce({
      id: "staged-oauth",
      agentId: "codex",
      status: "pending",
      authUrl: "https://chatgpt.com/auth/start",
    })
    .mockResolvedValueOnce({
      id: "staged-device",
      agentId: "codex",
      status: "pending",
      verificationUrl: "https://chatgpt.com/device",
      userCode: "WXYZ-1234",
    })
    .mockResolvedValueOnce({
      id: "staged-apikey",
      agentId: "codex",
      accountId: "acc_key",
      status: "completed",
      committedAccountId: "acc_key",
      committedLabel: "Codex API Key",
      deduplicated: false,
    });

  const onCompleted = vi.fn();
  render(
    <AccountSignInRow
      token="fixture"
      provider="codex"
      onCompleted={onCompleted}
      onCancel={vi.fn()}
    />,
  );

  await screen.findByText("https://chatgpt.com/auth/start");

  // Switch to device code: cancels previous pending session and shows userCode.
  fireEvent.click(screen.getByRole("button", { name: "设备码" }));
  await screen.findByText("WXYZ-1234");
  expect(cancelAccountLogin).toHaveBeenCalledWith("fixture", "staged-oauth");
  expect(startAddAccountSession).toHaveBeenCalledWith(
    "fixture",
    "codex",
    "chatgptDeviceCode",
    undefined,
  );

  // Switch to API Key and submit.
  fireEvent.click(screen.getByRole("button", { name: "API Key" }));
  await waitFor(() =>
    expect(cancelAccountLogin).toHaveBeenCalledWith("fixture", "staged-device"),
  );
  fireEvent.change(screen.getByLabelText("Codex API Key"), {
    target: { value: "sk-test-staged" },
  });
  fireEvent.click(screen.getByRole("button", { name: "确认添加" }));

  await waitFor(() =>
    expect(onCompleted).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "completed",
        committedAccountId: "acc_key",
        committedLabel: "Codex API Key",
      }),
    ),
  );
});

it("polls pending session until completed and forwards deduplicated result", async () => {
  vi.useFakeTimers();
  vi.mocked(startAddAccountSession).mockResolvedValue({
    id: "staged-claude",
    agentId: "claude",
    status: "pending",
    authUrl: "https://claude.ai/oauth/test",
  });
  vi.mocked(fetchAccountLogin).mockResolvedValue({
    id: "staged-claude",
    agentId: "claude",
    accountId: "acc_existing",
    status: "completed",
    committedAccountId: "acc_existing",
    committedLabel: "alice@example.test",
    deduplicated: true,
  });

  const onCompleted = vi.fn();
  render(
    <AccountSignInRow
      token="fixture"
      provider="claude"
      onCompleted={onCompleted}
      onCancel={vi.fn()}
    />,
  );

  await act(async () => {
    await Promise.resolve();
  });
  expect(startAddAccountSession).toHaveBeenCalledWith(
    "fixture",
    "claude",
    "claude",
    undefined,
  );

  await act(async () => {
    vi.advanceTimersByTime(1600);
    await Promise.resolve();
  });

  expect(fetchAccountLogin).toHaveBeenCalledWith("fixture", "staged-claude");
  expect(onCompleted).toHaveBeenCalledWith(
    expect.objectContaining({
      committedAccountId: "acc_existing",
      deduplicated: true,
    }),
  );
});
