import "@testing-library/jest-dom/vitest";
import { ChatMessage } from "@/components/chat-message";
import { botApi } from "@/lib/bot-api";
import { cleanup, render, waitFor } from "@testing-library/react";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

const assistantRole = "assistant" as const;
const profile = {
  version: 1 as const,
  name: "Zora",
  tagline: "助手",
  avatarMode: "ghost" as const,
  ghostAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
  customAvatar: null,
  personaPresetId: null,
  updatedAt: "now",
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("renders the default logo centered at 16px in the actual 24px chat avatar", async () => {
  vi.spyOn(botApi, "profile").mockResolvedValue({ profile, avatarUrl: null });
  const { container } = render(
    <ChatMessage role={assistantRole} isStreaming contentBlocks={[]} />,
  );
  const background = container.querySelector<HTMLElement>(
    "[data-assistant-avatar]",
  );
  expect(background).toHaveClass(
    "size-6",
    "items-center",
    "justify-center",
    "rounded-full",
  );
  await waitFor(() => expect(botApi.profile).toHaveBeenCalledWith("local"));
  expect(background?.firstElementChild).toHaveStyle({
    width: "16px",
    height: "16px",
  });
  expect(background?.querySelector("svg")).toBeInTheDocument();
  expect(
    background?.querySelector(".animate-logo-float"),
  ).not.toBeInTheDocument();
});
it("renders a custom avatar at 24px in the actual chat avatar", async () => {
  vi.spyOn(botApi, "profile").mockResolvedValue({
    profile: {
      ...profile,
      avatarMode: "custom",
      customAvatar: {
        fileName: "avatar.webp",
        mimeType: "image/webp",
        hash: "12345678",
        updatedAt: "now",
      },
    },
    avatarUrl: "/api/bot/avatar",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("image", { status: 200 })),
  );
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = vi.fn(() => "blob:chat-avatar");
      static revokeObjectURL = vi.fn();
    },
  );
  const { container } = render(
    <ChatMessage role={assistantRole} isStreaming contentBlocks={[]} />,
  );
  const background = container.querySelector<HTMLElement>(
    "[data-assistant-avatar]",
  );
  await waitFor(() =>
    expect(background?.querySelector("img")).toHaveAttribute(
      "src",
      "blob:chat-avatar",
    ),
  );
  expect(background?.querySelector("img")).toHaveStyle({
    width: "24px",
    height: "24px",
  });
  expect(background?.querySelector("img")).toHaveClass("object-cover");
});
