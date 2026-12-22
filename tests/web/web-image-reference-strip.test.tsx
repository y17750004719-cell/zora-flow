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
  const added = screen.getAllByRole("button", {
    name: "已加入，点击定位到画布",
  });
  expect(added).toHaveLength(2);
  for (const button of added) expect(button).toBeEnabled();
});

it("keeps the card when both lightbox variants fail and retries the full image", async () => {
  render(<WebImageReferenceStrip output={output} toolCallId="call" />);
  const card = screen.getByAltText(image.title);
  fireEvent.click(card);
  const viewer = within(screen.getByRole("dialog"));
  fireEvent.error(viewer.getByAltText(image.title));
  expect(await viewer.findByText("原图受限 · 显示预览图")).toBeVisible();
  expect(viewer.getByAltText(image.title)).toHaveAttribute(
    "src",
    webImageProxyUrl(image.proxyToken, "thumb"),
  );
  fireEvent.error(viewer.getByAltText(image.title));
  expect(viewer.getByText("无法加载参考图。")).toBeVisible();
  expect(viewer.getByRole("link", { name: "查看原页" })).toHaveAttribute(
    "href",
    image.sourceUrl,
  );
  fireEvent.click(viewer.getByRole("button", { name: "重试" }));
  expect(viewer.getByAltText(image.title)).toHaveAttribute(
    "src",
    webImageProxyUrl(image.proxyToken, "full"),
  );
  fireEvent.click(viewer.getByRole("button", { name: "Close image viewer" }));
  expect(screen.getByAltText(image.title)).toBe(card);
});

it("reads the fallback header after a successful full image and keeps source links outside the preview button", async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(null, {
      headers: { "X-Zora-Image-Fallback": "thumbnail" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  render(<WebImageReferenceStrip output={output} toolCallId="call" />);
  const link = screen.getAllByRole("link", { name: "gallery.example" })[0];
  if (!link) throw new Error("Missing source link");
  expect(link.closest("button")).toBeNull();
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  fireEvent.click(link);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByAltText(image.title));
  const viewer = within(screen.getByRole("dialog"));
  fireEvent.load(viewer.getByAltText(image.title));
  expect(await viewer.findByText("原图受限 · 显示预览图")).toBeVisible();
  expect(fetchMock).toHaveBeenCalledWith(
    webImageProxyUrl(image.proxyToken, "full"),
    expect.objectContaining({ method: "HEAD" }),
  );
});

it("pages and consumes vertical wheel movement only while there is space to scroll", () => {
  render(<WebImageReferenceStrip output={output} toolCallId="call" />);
  const track = screen.getByAltText(image.title).closest(".overflow-x-auto");
  if (!(track instanceof HTMLElement)) throw new Error("Missing scroll track");
  Object.defineProperties(track, {
    clientWidth: { value: 200 },
    scrollWidth: { value: 500 },
    scrollBy: { value: vi.fn() },
  });
  fireEvent.scroll(track);
  const next = screen.getByRole("button", { name: "向右翻页" });
  expect(next).toBeVisible();
  fireEvent.click(next);
  expect(track.scrollBy).toHaveBeenCalledWith({
    left: 170,
    behavior: "smooth",
  });
  const wheel = (init: WheelEventInit) => {
    const event = new WheelEvent("wheel", {
      ...init,
      bubbles: true,
      cancelable: true,
    });
    fireEvent(track, event);
    return event.defaultPrevented;
  };
  expect(wheel({ deltaY: -10 })).toBe(false);
  expect(wheel({ deltaY: 80 })).toBe(true);
  expect(track.scrollLeft).toBe(80);
  expect(screen.getByRole("button", { name: "向左翻页" })).toBeVisible();
  expect(wheel({ deltaX: 200, deltaY: 10 })).toBe(false);
  expect(wheel({ ctrlKey: true, deltaY: 10 })).toBe(false);
  track.scrollLeft = 300;
  expect(wheel({ deltaY: 10 })).toBe(false);
  expect(wheel({ deltaY: -10 })).toBe(true);
});
