import "@testing-library/jest-dom/vitest";
import { OpenPencilHost } from "@/components/editors/open-pencil-host";
import { hasOpenDialog } from "@/components/workflow/utils/dialog-shortcuts";
import {
  OpenPencilProvider,
  useOpenPencil,
} from "@/lib/open-pencil/open-pencil-context";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const status = vi.hoisted(() => vi.fn());
vi.mock("@/lib/open-pencil/api", () => ({ fetchOpenPencilStatus: status }));
const origin = "http://127.0.0.1:41002";
const valid = { available: true, origin, url: `${origin}/` };

function Fixture({ restore }: { restore: () => void }) {
  const editor = useOpenPencil();
  if (!editor) throw new Error("Missing provider");
  return (
    <>
      <button
        type="button"
        onClick={() =>
          void editor.openOpenPencil({
            source: "sidebar",
            onAfterReturn: restore,
          })
        }
      >
        侧栏打开
      </button>
      <button
        type="button"
        onClick={() => {
          for (let i = 0; i < 100; i++)
            void editor.openOpenPencil({
              source: "node",
              nodeId: String(i),
              onAfterReturn: restore,
            });
        }}
      >
        卡片打开
      </button>
      <button type="button" onClick={() => editor.setChatRightInset(485)}>
        展开聊天
      </button>
      <button type="button" onClick={() => editor.setChatRightInset(0)}>
        收起聊天
      </button>
      <button type="button" onClick={() => editor.setChatResizing(true)}>
        拖动聊天
      </button>
      <textarea aria-label="聊天输入" />
      <OpenPencilHost />
    </>
  );
}

function mount() {
  const restore = vi.fn();
  const view = render(
    <OpenPencilProvider>
      <Fixture restore={restore} />
    </OpenPencilProvider>,
  );
  return { ...view, restore };
}

async function enter() {
  const frame = await screen.findByTitle<HTMLIFrameElement>("OpenPencil");
  act(() =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        origin,
        data: { openpencil: 1, event: "ready" },
      }),
    ),
  );
  return frame;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  status.mockReset();
});

it("loads lazily, merges entries and keeps one iframe until confirmed close", async () => {
  status.mockResolvedValue(valid);
  const { container, restore } = mount();
  expect(container.querySelector("iframe")).toBeNull();
  expect(status).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("卡片打开"));
  await screen.findByTitle("OpenPencil");
  await act(async () => {
    fireEvent.click(screen.getByText("侧栏打开"));
  });
  const frame = await enter();
  expect(status).toHaveBeenCalledOnce();
  expect(hasOpenDialog(null)).toBe(true);
  expect(frame).toHaveAttribute("allow", "clipboard-read; clipboard-write");
  const url = new URL(frame.getAttribute("src") ?? "");
  expect(url.searchParams.get("embedder")).toBe(window.location.origin);
  expect(url.searchParams.get("zoraTheme")).toBe("1");
  fireEvent.click(screen.getByText("展开聊天"));
  expect(frame.parentElement?.parentElement).toHaveStyle({ right: "485px" });
  fireEvent.click(screen.getByText("拖动聊天"));
  expect(frame).toHaveClass("pointer-events-none");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "聊天照常输入" },
  });
  expect(screen.getByRole("textbox")).toHaveValue("聊天照常输入");
  fireEvent.click(screen.getByText("收起聊天"));
  expect(frame.parentElement?.parentElement).toHaveStyle({ right: "0px" });
  const back = screen.getByRole("button", { name: "返回画布" });
  expect(back).toHaveAttribute("title", "返回画布");
  expect(back.parentElement?.textContent).toBe("");
  fireEvent.click(back);
  expect(restore).toHaveBeenCalledOnce();
  expect(frame.parentElement?.parentElement).toHaveClass("invisible");
  expect(hasOpenDialog(null)).toBe(false);
  fireEvent.click(screen.getByText("侧栏打开"));
  await waitFor(() =>
    expect(frame.parentElement?.parentElement).not.toHaveClass("invisible"),
  );
  expect(container.querySelector("iframe")).toBe(frame);
  expect(container.querySelectorAll("iframe")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "关闭编辑器并释放内存" }));
  expect(await screen.findByRole("dialog")).toHaveTextContent(
    "关闭 OpenPencil 并释放内存？",
  );
  fireEvent.click(screen.getByRole("button", { name: "关闭编辑器" }));
  await waitFor(() => expect(container.querySelector("iframe")).toBeNull());
});

it("shows missing bundle recovery and can retry", async () => {
  status
    .mockResolvedValueOnce({ available: false, reason: "missing_bundle" })
    .mockResolvedValue(valid);
  mount();
  fireEvent.click(screen.getByText("侧栏打开"));
  expect(await screen.findByRole("alert")).toHaveTextContent("资源缺失");
  expect(screen.getByRole("button", { name: "返回画布" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await enter();
  expect(status).toHaveBeenCalledTimes(2);
});

it("drops a frame that fails to signal readiness in 15 seconds", async () => {
  vi.useFakeTimers();
  status.mockResolvedValue(valid);
  const { container } = mount();
  await act(async () => {
    fireEvent.click(screen.getByText("侧栏打开"));
  });
  expect(container.querySelector("iframe")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000);
  });
  expect(screen.getByRole("alert")).toHaveTextContent("加载超时");
  expect(container.querySelector("iframe")).toBeNull();
});
