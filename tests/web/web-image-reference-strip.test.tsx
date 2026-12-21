import "@testing-library/jest-dom/vitest";
import { ChatCanvasActionsProvider } from "@/components/chat/chat-canvas-actions-context";
import { WebImageReferenceStrip } from "@/components/chat/web-image-reference-strip";
import { ToastProvider, useToast } from "@/components/toast";
import { webImageProxyUrl } from "@/lib/local-media-url";
import { refreshWebImageTokens } from "@/lib/server-api";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { WebReferenceImage } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/lib/server-api", () => ({ refreshWebImageTokens: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const image = {
  id: "one",
  title: "Sea cliff",
  imageUrl: "https://cdn.example/one.png",
  thumbnailUrl: "https://cdn.example/thumb.png",
  sourceUrl: "https://gallery.example/one",
  proxyToken: "token-one",
  width: 1200,
  height: 800,
};
const second = {
  ...image,
  id: "two",
  title: "Sea arch",
  proxyToken: "token-two",
};
const output = {
  query: "coast",
  summary: "Two references",
  images: [image, second],
};

it("uses proxy URLs exclusively and hides failed cards, preserving a source link if every card fails", () => {
  render(<WebImageReferenceStrip output={output} toolCallId="call" />);
  expect(screen.getByAltText(image.title)).toHaveAttribute(
    "src",
    webImageProxyUrl(image.proxyToken),
  );
  expect(screen.queryByRole("button", { name: "加入画布" })).toBeNull();
  fireEvent.error(screen.getByAltText(image.title));
  expect(screen.queryByAltText(image.title)).toBeNull();
  expect(screen.getByAltText(second.title)).toBeVisible();
  fireEvent.error(screen.getByAltText(second.title));
  expect(screen.getByRole("link", { name: "gallery.example" })).toHaveAttribute(
    "rel",
    "noopener noreferrer",
  );
});

it("uses a single original-page link for a degraded preview", () => {
  render(
    <WebImageReferenceStrip
      toolCallId="call"
      output={{
        kind: "webpage",
        title: "Photo gallery",
        summary: "Could not load",
        url: image.sourceUrl,
        degraded: true,
        images: [],
      }}
    />,
  );
  expect(screen.getByText("Photo gallery")).toBeVisible();
  expect(screen.getByRole("link")).toHaveAttribute("href", image.sourceUrl);
  expect(screen.queryByRole("img")).toBeNull();
});

it("refreshes a 410 once using the stored tool message, then hides a failed replacement", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 410 }));
  vi.stubGlobal("fetch", fetch);
  vi.mocked(refreshWebImageTokens).mockResolvedValue({
    tokens: { one: "updated" },
  });
  render(
    <ChatCanvasActionsProvider
      value={{
        sessionId: "session",
        toolMessageIds: new Map([["call", "message"]]),
      }}
    >
      <WebImageReferenceStrip
        output={output}
        toolCallId="call"
        accessToken="login"
      />
    </ChatCanvasActionsProvider>,
  );
  fireEvent.error(screen.getByAltText(image.title));
  const retried = await screen.findByAltText(image.title);
  expect(retried).toHaveAttribute("src", webImageProxyUrl("updated"));
  expect(refreshWebImageTokens).toHaveBeenCalledWith("login", {
    sessionId: "session",
    messageId: "message",
    toolCallId: "call",
  });
  fireEvent.error(retried);
  expect(screen.queryByAltText(image.title)).toBeNull();
  expect(refreshWebImageTokens).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("opens the full-resolution lightbox and shares add progress, retry and success across both controls", async () => {
  let finish!: () => void;
  const persist = vi
    .fn<(image: WebReferenceImage) => Promise<void>>()
    .mockRejectedValueOnce(new Error("failed"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  function Strip() {
    const toast = useToast();
    return (
      <ChatCanvasActionsProvider
        value={{
          sessionId: "session",
          toolMessageIds: new Map(),
          onAddWebImageToCanvas: async (item) => {
            try {
              await persist(item);
              toast.success("已加入画布");
            } catch (error) {
              toast.error("加入画布失败");
              throw error;
            }
          },
        }}
      >
        <WebImageReferenceStrip
          output={{ ...output, images: [image] }}
          toolCallId="call"
        />
      </ChatCanvasActionsProvider>
    );
  }
  render(
    <ToastProvider>
      <Strip />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByAltText(image.title));
  const viewer = within(screen.getByRole("dialog"));
  expect(viewer.getByAltText(image.title)).toHaveAttribute(
    "src",
    webImageProxyUrl(image.proxyToken, "full"),
  );
  await waitFor(() => expect(viewer.getByText(image.title)).toBeVisible());
  expect(viewer.getByText(/gallery.example · 1200 × 800/)).toBeVisible();
  expect(viewer.getByRole("link", { name: "查看原页" })).toHaveAttribute(
    "rel",
    "noopener noreferrer",
  );
  fireEvent.click(viewer.getByRole("button", { name: "加入画布" }));
  await waitFor(() => expect(screen.getByText("加入画布失败")).toBeVisible());
  const [card, lightbox] = screen.getAllByRole("button", { name: "加入画布" });
  if (!card || !lightbox) throw new Error("Missing add controls");
  act(() => {
    card.click();
    lightbox.click();
  });
  expect(persist).toHaveBeenCalledTimes(2);
  for (const button of screen.getAllByRole("button", { name: "正在加入画布" }))
    expect(button).toBeDisabled();
  await act(async () => finish());
  await waitFor(() => expect(screen.getByText("已加入画布")).toBeVisible());
  expect(screen.getAllByRole("button", { name: "已加入" })).toHaveLength(2);
});
