import "@testing-library/jest-dom/vitest";
import { BotIdentityPanel } from "@/components/bot/bot-identity-panel";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const api = vi.hoisted(() => ({
  deleteAvatar: vi.fn(async () => ({})),
  updateProfile: vi.fn(async () => ({})),
}));
vi.mock("@/lib/bot-api", () => ({ botApi: api }));
vi.mock("@/components/bot/bot-identity-avatar", () => ({
  BotIdentityAvatar: () => null,
}));
vi.mock("@/components/settings/agent-avatar-settings-section", () => ({
  AgentAvatarSettingsSection: () => null,
}));
it("confirms before deleting an uploaded avatar and refreshes", async () => {
  const refresh = vi.fn(async () => {});
  render(
    <BotIdentityPanel
      token="token"
      refresh={refresh}
      report={vi.fn()}
      profile={{
        avatarUrl: "/avatar",
        profile: {
          version: 1,
          name: "Zora",
          tagline: "",
          avatarMode: "custom",
          ghostAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
          customAvatar: {
            fileName: "avatar.webp",
            mimeType: "image/webp",
            hash: "12345678",
            updatedAt: "now",
          },
          personaPresetId: null,
          updatedAt: "now",
        },
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "头像菜单" }));
  fireEvent.click(screen.getByRole("button", { name: "删除自定义头像" }));
  expect(api.deleteAvatar).not.toHaveBeenCalled();
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
  await waitFor(() => expect(api.deleteAvatar).toHaveBeenCalledWith("token"));
  expect(refresh).toHaveBeenCalled();
});

it("edits inline with Enter and cancels with Escape", async () => {
  render(
    <BotIdentityPanel
      token="token"
      refresh={async () => {}}
      report={vi.fn()}
      profile={{
        avatarUrl: null,
        profile: {
          version: 1,
          name: "Zora",
          tagline: "助手",
          avatarMode: "ghost",
          ghostAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
          customAvatar: null,
          personaPresetId: null,
          updatedAt: "now",
        },
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "编辑名称" }));
  const name = screen.getByRole("textbox", { name: "名称" });
  fireEvent.change(name, { target: { value: "新名称" } });
  fireEvent.keyDown(name, { key: "Enter", isComposing: true, keyCode: 229 });
  expect(api.updateProfile).not.toHaveBeenCalled();
  fireEvent.keyDown(name, { key: "Enter" });
  await waitFor(() =>
    expect(api.updateProfile).toHaveBeenCalledWith("token", { name: "新名称" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "编辑职责定位" }));
  const tagline = screen.getByRole("textbox", { name: "职责定位" });
  fireEvent.change(tagline, { target: { value: "取消" } });
  fireEvent.keyDown(tagline, { key: "Escape" });
  expect(api.updateProfile).toHaveBeenCalledTimes(1);
});

it("closes the avatar menu on outside click and Escape", () => {
  const { unmount } = render(
    <BotIdentityPanel
      token="token"
      refresh={async () => {}}
      report={vi.fn()}
      profile={{
        avatarUrl: null,
        profile: {
          version: 1,
          name: "Zora",
          tagline: "",
          avatarMode: "ghost",
          ghostAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
          customAvatar: null,
          personaPresetId: null,
          updatedAt: "now",
        },
      }}
    />,
  );
  const button = screen.getByRole("button", { name: "头像菜单" });
  fireEvent.click(button);
  fireEvent.mouseDown(document.body);
  expect(button).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(button);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(button).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(button);
  const remove = vi.spyOn(document, "removeEventListener");
  unmount();
  expect(remove).toHaveBeenCalledWith("mousedown", expect.any(Function));
  expect(remove).toHaveBeenCalledWith("keydown", expect.any(Function));
  remove.mockRestore();
});
