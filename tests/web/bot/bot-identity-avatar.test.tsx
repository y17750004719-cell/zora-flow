import "@testing-library/jest-dom/vitest";
import { BotIdentityAvatar } from "@/components/bot/bot-identity-avatar";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { type BotProfile, DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/components/agent-bot-avatar", () => ({
  AgentBotAvatar: () => <span>幽灵头像</span>,
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("loads an authenticated custom image and falls back on failure", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("image", { status: 200 })),
  );
  const create = vi.fn(() => "blob:test-avatar");
  URL.createObjectURL = create;
  URL.revokeObjectURL = vi.fn();
  const profile: BotProfile = {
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
  };
  const { rerender } = render(
    <BotIdentityAvatar
      fallback="ghost"
      size={16}
      imageSize={24}
      profile={{ profile, avatarUrl: "/api/bot/avatar?v=12345678" }}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("presentation")).toHaveAttribute(
      "src",
      "blob:test-avatar",
    ),
  );
  expect(screen.getByRole("presentation")).toHaveStyle({
    width: "24px",
    height: "24px",
  });
  expect(create).toHaveBeenCalled();
  rerender(
    <BotIdentityAvatar
      fallback="ghost"
      size={24}
      profile={{
        profile: { ...profile, avatarMode: "ghost" },
        avatarUrl: null,
      }}
    />,
  );
  await waitFor(() => expect(screen.getByText("幽灵头像")).toBeInTheDocument());
  rerender(
    <BotIdentityAvatar
      fallback="ghost"
      size={24}
      profile={{ profile, avatarUrl: "/api/bot/avatar?v=12345678" }}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("presentation")).toBeInTheDocument(),
  );
  fireEvent.error(screen.getByRole("presentation"));
  expect(screen.getByText("幽灵头像")).toBeInTheDocument();
});

it("uses the static project logo both at rest and while working", () => {
  const { container, rerender } = render(
    <BotIdentityAvatar size={16} imageSize={24} />,
  );
  expect(container.querySelector("svg")).toBeInTheDocument();
  expect(container.firstElementChild).toHaveStyle({
    width: "16px",
    height: "16px",
  });
  expect(screen.queryByText("幽灵头像")).not.toBeInTheDocument();
  rerender(<BotIdentityAvatar size={24} working />);
  expect(container.querySelector("svg")).toBeInTheDocument();
  expect(container.firstElementChild).toHaveClass(
    "items-center",
    "justify-center",
  );
  expect(
    container.querySelector(".animate-logo-float"),
  ).not.toBeInTheDocument();
});
