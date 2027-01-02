// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { OpenPencilBottomChatDock } from "@/components/chat/open-pencil-bottom-chat-dock";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("keeps the composer mounted and folds the history on Esc, outside click, and iframe focus", async () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const outside = vi.fn();
  window.addEventListener("keydown", outside);
  const editor: ComponentProps<typeof OpenPencilBottomChatDock>["editor"] = {
    frame: { current: frame },
    session: { kind: "standalone", seq: 1 },
    status: "open",
    promoting: false,
    promoteStandaloneToProject: vi.fn(),
    resolveRemoteConflict: vi.fn(),
  };
  const view = (docked: boolean, busy = false) => (
    <OpenPencilBottomChatDock
      editor={docked ? editor : undefined}
      busy={busy}
      history={<p>已有对话</p>}
    >
      <textarea aria-label="聊天草稿" />
    </OpenPencilBottomChatDock>
  );
  try {
    const mounted = render(view(false));
    const composer = screen.getByRole("textbox");
    fireEvent.change(composer, { target: { value: "待发送草稿" } });
    mounted.rerender(view(true));
    const history = screen.getByLabelText("聊天记录");
    expect(history).toHaveClass("max-h-[228px]");
    const collapsed = () =>
      expect(screen.getByRole("button", { name: "记录" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    fireEvent.click(screen.getByRole("button", { name: "记录" }));
    const portal = document.createElement("div");
    portal.dataset.nativeChatPortal = "true";
    document.body.append(portal);
    fireEvent.pointerDown(portal);
    expect(screen.getByRole("button", { name: "收起" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    portal.remove();
    fireEvent.click(screen.getByRole("button", { name: "收起" }));
    collapsed();
    fireEvent.focus(composer);
    expect(screen.getByRole("button", { name: "收起" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    fireEvent.keyDown(composer, { key: "Delete" });
    fireEvent.keyDown(composer, { key: "Escape" });
    collapsed();
    expect(outside).not.toHaveBeenCalled();
    fireEvent.pointerDown(composer);
    fireEvent.pointerDown(document.body);
    collapsed();
    fireEvent.click(screen.getByRole("button", { name: "记录" }));
    Object.defineProperty(document, "activeElement", {
      configurable: true,
      get: () => frame,
    });
    fireEvent(window, new Event("blur"));
    await waitFor(collapsed);
    mounted.rerender(view(true, true));
    expect(screen.getByRole("button", { name: "收起" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "收起" }));
    collapsed();
    mounted.rerender(view(false));
    expect(screen.getByRole("textbox")).toBe(composer);
    expect(composer).toHaveValue("待发送草稿");
    expect(screen.getByText("已有对话")).toBeVisible();
  } finally {
    Reflect.deleteProperty(document, "activeElement");
    frame.remove();
    window.removeEventListener("keydown", outside);
  }
});

it("promotes an open standalone sketch through the editor controller", async () => {
  const promoteStandaloneToProject = vi.fn().mockResolvedValue(undefined);
  const editor: ComponentProps<typeof OpenPencilBottomChatDock>["editor"] = {
    status: "open",
    frame: { current: null },
    session: { kind: "standalone", seq: 1 },
    promoting: false,
    promoteStandaloneToProject,
    resolveRemoteConflict: vi.fn(),
  };
  render(
    <OpenPencilBottomChatDock editor={editor} busy={false} history={null}>
      输入区
    </OpenPencilBottomChatDock>,
  );
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "一键新建项目设计稿" })),
  );
  expect(promoteStandaloneToProject).toHaveBeenCalledOnce();
});

it("shows the pending standalone document without removing the dirty draft indicator", () => {
  const resolveRemoteDraft = vi.fn();
  const editor: ComponentProps<typeof OpenPencilBottomChatDock>["editor"] = {
    status: "open",
    frame: { current: null },
    session: {
      kind: "standalone",
      seq: 1,
      dirty: true,
      remoteDocumentPending: {
        appId: "open-pencil",
        id: "remote",
        projectId: "studio",
        title: "新海报",
        revision: 2,
        sourceAssetId: "source",
        previewRevision: null,
        previewAssetId: null,
        updatedAt: "2027-01-02T00:00:00.000Z",
        editorVersion: "v0.19.0",
      },
    },
    promoting: false,
    promoteStandaloneToProject: vi.fn(),
    resolveRemoteConflict: vi.fn(),
    resolveRemoteDraft,
  };
  render(
    <OpenPencilBottomChatDock editor={editor} busy={false} history={null}>
      输入区
    </OpenPencilBottomChatDock>,
  );
  expect(screen.getByText("未保存")).toBeVisible();
  expect(screen.getByText("助手新建了「新海报」")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "切换查看" }));
  fireEvent.click(screen.getByRole("button", { name: "暂不切换" }));
  expect(resolveRemoteDraft.mock.calls).toEqual([["switch"], ["dismiss"]]);
});
