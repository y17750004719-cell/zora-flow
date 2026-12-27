// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { NativeChatMessageActions } from "@/components/chat/native-chat-message-actions";
import { ImageArtifactCard } from "@/components/chat/tool-media-preview";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
afterEach(cleanup);
it("places the timestamp after every message action", () => {
  render(
    <NativeChatMessageActions
      text="hello"
      onQuote={vi.fn()}
      onRetry={vi.fn()}
      createdAt="2026-01-01T12:00:00Z"
    />,
  );
  const bar = screen.getByLabelText("消息操作");
  expect(bar.lastElementChild?.tagName).toBe("TIME");
  expect(bar.querySelectorAll("button").length).toBeGreaterThan(3);
});
it("does not repeat normalized model name under the title", () => {
  render(
    <ImageArtifactCard
      artifact={{
        type: "image",
        url: "/x",
        title: "ＣＯＤＥＸ 原生生图",
        width: 2,
        height: 2,
        mimeType: "image/png",
      }}
      cardTitle="生成图片"
      modelName="Codex 原生生图"
      aspectRatio="1:1"
      hasDetails={false}
      expanded={false}
      detailsId="d"
      onOpenPanel={vi.fn()}
    />,
  );
  expect(screen.getByText("ＣＯＤＥＸ 原生生图")).toBeInTheDocument();
  expect(screen.queryByText("Codex 原生生图")).not.toBeInTheDocument();
});
