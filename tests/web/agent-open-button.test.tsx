import { AgentOpenButton } from "@/components/canvas/agent-open-button";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { createRef, useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const probes = vi.hoisted(() => ({
  breakpoint: "desktop",
  reducedMotion: false,
  reset: undefined as (() => void) | undefined,
}));
vi.mock("@/hooks/use-breakpoint", () => ({
  useBreakpoint: () => probes.breakpoint,
}));
vi.mock("@/components/ui/motif/use-prefers-reduced-motion", () => ({
  usePrefersReducedMotion: () => probes.reducedMotion,
}));
vi.mock("@/components/agent-bot-avatar", () => ({
  AgentBotAvatar: (props: { state: string }) => (
    <span data-state={props.state} />
  ),
}));
vi.mock("@/lib/agent-avatar-sync", () => ({
  broadcastAgentBotPositionReset: vi.fn(),
  subscribeAgentAvatarChanges: (handlers: { onResetPosition: () => void }) => {
    probes.reset = handlers.onResetPosition;
    return () => {
      probes.reset = undefined;
    };
  },
}));

describe("AgentOpenButton", () => {
  beforeAll(() => {
    class TestPointerEvent extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    }
    window.PointerEvent = TestPointerEvent as typeof PointerEvent;
    HTMLElement.prototype.setPointerCapture = vi.fn();
    HTMLElement.prototype.releasePointerCapture = vi.fn();
    HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
    probes.breakpoint = "desktop";
    probes.reducedMotion = false;
    vi.restoreAllMocks();
  });

  it("toggles on click, isolates canvas events, and changes the busy state", () => {
    const onToggle = vi.fn();
    const canvasMouseDown = vi.fn();
    const containerRef = createRef<HTMLDivElement>();
    render(
      <div onMouseDown={canvasMouseDown}>
        <div ref={containerRef}>
          <AgentOpenButton
            open={false}
            onToggle={onToggle}
            avatarConfig={DEFAULT_AGENT_AVATAR_CONFIG}
            busy
            rightInset={0}
            canvasSurfaceTheme="light"
            containerRef={containerRef}
          />
        </div>
      </div>,
    );
    const button = screen.getByRole("button", { name: /打开 Agent 面板/ });
    expect(document.querySelector('[data-state="working"]')).not.toBeNull();
    fireEvent.pointerDown(button, {
      button: 0,
      pointerId: 1,
      clientX: 0,
      clientY: 0,
    });
    fireEvent.pointerUp(button, { pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.mouseDown(button);
    fireEvent.click(button, { detail: 1 });
    expect(onToggle).toHaveBeenCalledOnce();
    expect(canvasMouseDown).not.toHaveBeenCalled();
  });

  it("does not turn a drag into a panel toggle", () => {
    const onToggle = vi.fn();
    const containerRef = createRef<HTMLDivElement>();
    render(
      <div>
        <div ref={containerRef}>
          <AgentOpenButton
            open
            onToggle={onToggle}
            avatarConfig={DEFAULT_AGENT_AVATAR_CONFIG}
            rightInset={0}
            canvasSurfaceTheme="dark"
            containerRef={containerRef}
          />
        </div>
      </div>,
    );
    const button = screen.getByRole("button", { name: /收起 Agent 面板/ });
    fireEvent.pointerDown(button, {
      button: 0,
      pointerId: 2,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerMove(button, { pointerId: 2, clientX: 20, clientY: 20 });
    fireEvent.pointerUp(button, { pointerId: 2, clientX: 20, clientY: 20 });
    fireEvent.click(button, { detail: 1 });
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("paints the measured position before enabling movement transitions", () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const containerRef = createRef<HTMLDivElement>();
    render(
      <div ref={containerRef}>
        <AgentOpenButton
          open
          onToggle={() => {}}
          avatarConfig={DEFAULT_AGENT_AVATAR_CONFIG}
          rightInset={600}
          canvasSurfaceTheme="light"
          containerRef={containerRef}
        />
      </div>,
    );
    const button = screen.getByRole("button", { name: /收起 Agent 面板/ });
    expect(button.style.visibility).toBe("visible");
    expect(button.style.transition).toBe("none");
    act(() => frames.shift()?.(0));
    expect(button.style.transition).toBe("none");
    act(() => frames.shift()?.(16));
    expect(button.style.transition).toBe("transform 200ms ease-out");
  });

  it("keeps the in-progress pointer position during a parent rerender", () => {
    const containerRef = createRef<HTMLDivElement>();
    const toolbarRef = createRef<HTMLDivElement>();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 1440, height: 900 }),
    );
    const view = (busy: boolean) => (
      <div ref={containerRef}>
        <div ref={toolbarRef} />
        <AgentOpenButton
          open={false}
          onToggle={vi.fn()}
          avatarConfig={DEFAULT_AGENT_AVATAR_CONFIG}
          busy={busy}
          rightInset={0}
          canvasSurfaceTheme="light"
          containerRef={containerRef}
          exclusionRefs={[toolbarRef]}
        />
      </div>
    );
    const { rerender } = render(view(false));
    const button = screen.getByRole("button", { name: /打开 Agent 面板/ });
    fireEvent.pointerDown(button, {
      pointerId: 1,
      button: 0,
      clientX: 1345,
      clientY: 49,
    });
    fireEvent.pointerMove(button, {
      pointerId: 1,
      clientX: 700,
      clientY: 200,
    });
    const draggedPosition = button.style.transform;
    rerender(view(true));
    expect(button.style.transform).toBe(draggedPosition);
    expect(button.style.transform).toBe("translate3d(700px, 200px, 0)");
  });

  it("honors reduced motion, opens an accessible bounded menu, and broadcasts reset", async () => {
    const { broadcastAgentBotPositionReset } = await import(
      "@/lib/agent-avatar-sync"
    );
    localStorage.setItem(
      "zora:agent-bot-position:v1",
      JSON.stringify({
        anchorX: "right",
        offsetX: 0,
        anchorY: "top",
        offsetY: 0,
      }),
    );
    const containerRef = createRef<HTMLDivElement>();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 1000, height: 800 }),
    );
    probes.reducedMotion = true;
    const { container } = render(
      <div ref={containerRef}>
        <AgentOpenButton
          open={false}
          onToggle={vi.fn()}
          avatarConfig={DEFAULT_AGENT_AVATAR_CONFIG}
          rightInset={0}
          canvasSurfaceTheme="light"
          containerRef={containerRef}
        />
      </div>,
    );
    const button = screen.getByRole("button", { name: /打开 Agent 面板/ });
    expect(button.style.transition).toBe("none");
    fireEvent.contextMenu(button, { clientX: 0, clientY: 0 });
    const menu = screen.getByRole("menu", { name: "Agent 助手菜单" });
    expect(Number.parseFloat(menu.style.left)).toBeGreaterThanOrEqual(8);
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: "恢复默认位置" }),
    );
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: "Zora 助手设置" }),
    );
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(document.activeElement).toBe(button);
    fireEvent.contextMenu(button, { clientX: 500, clientY: 400 });
    fireEvent.click(screen.getByRole("menuitem", { name: "恢复默认位置" }));
    expect(broadcastAgentBotPositionReset).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it("preserves full-viewport preferences across chat collisions and restores", async () => {
    const TestHarness = () => {
      const containerRef = createRef<HTMLDivElement>();
      const [open, setOpen] = useState(false);
      const [width, setWidth] = useState(600);
      return (
        <div ref={containerRef}>
          <button type="button" onClick={() => setWidth(300)}>
            Narrow chat
          </button>
          <button type="button" onClick={() => setWidth(600)}>
            Wide chat
          </button>
          <AgentOpenButton
            open={open}
            onToggle={() => setOpen((value) => !value)}
            avatarConfig={DEFAULT_AGENT_AVATAR_CONFIG}
            rightInset={open ? width : 0}
            canvasSurfaceTheme="light"
            containerRef={containerRef}
          />
        </div>
      );
    };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 1440, height: 900 }),
    );
    render(<TestHarness />);
    const button = screen.getByRole("button", { name: /打开 Agent 面板/ });
    const drag = (
      originX: number,
      originY: number,
      destinationX: number,
      destinationY: number,
    ) => {
      fireEvent.pointerDown(button, {
        pointerId: 1,
        button: 0,
        clientX: originX,
        clientY: originY,
      });
      fireEvent.pointerMove(button, {
        pointerId: 1,
        clientX: destinationX,
        clientY: destinationY,
      });
      fireEvent.pointerUp(button, {
        pointerId: 1,
        clientX: destinationX,
        clientY: destinationY,
      });
      fireEvent.click(button, { detail: 1 });
    };
    const stored = () =>
      JSON.parse(localStorage.getItem("zora:agent-bot-position:v1") ?? "null");
    const toggle = () => fireEvent.click(button, { detail: 1 });

    drag(1345, 49, 700, 200);
    const noCollisionPreference = stored();
    toggle();
    expect(button.style.transform).toBe("translate3d(700px, 200px, 0)");
    expect(stored()).toEqual(noCollisionPreference);
    toggle();

    drag(700, 200, 790, 200);
    const partialPreference = stored();
    toggle();
    expect(button.style.transform).toBe("translate3d(745px, 200px, 0)");
    expect(stored()).toEqual(partialPreference);
    toggle();
    await waitFor(() =>
      expect(button.style.transform).toBe("translate3d(790px, 200px, 0)"),
    );

    drag(790, 200, 1260, 200);
    const rightPreference = stored();
    toggle();
    expect(button.style.transform).toBe("translate3d(745px, 200px, 0)");
    expect(stored()).toEqual(rightPreference);
    toggle();
    await waitFor(() =>
      expect(button.style.transform).toBe("translate3d(1260px, 200px, 0)"),
    );

    act(() => probes.reset?.());
    expect(stored()).toBeNull();
    toggle();
    expect(button.style.transform).toBe("translate3d(745px, 49px, 0)");
    toggle();
    expect(button.style.transform).toBe("translate3d(1345px, 49px, 0)");

    fireEvent.click(screen.getByRole("button", { name: "Narrow chat" }));
    toggle();
    expect(button.style.transform).toBe("translate3d(1045px, 49px, 0)");
    fireEvent.click(screen.getByRole("button", { name: "Wide chat" }));
    expect(button.style.transform).toBe("translate3d(745px, 49px, 0)");
    expect(stored()).toBeNull();
    toggle();

    drag(1345, 49, 700, 200);
    const openCanvasPreference = stored();
    expect(button.style.transform).toBe("translate3d(700px, 200px, 0)");
    toggle();
    expect(button.style.transform).toBe("translate3d(700px, 200px, 0)");
    expect(stored()).toEqual(openCanvasPreference);
  });

  it("moves, resets, cancels with Escape and supports native keyboard activation", async () => {
    const onToggle = vi.fn();
    const onDoubleClick = vi.fn();
    const containerRef = createRef<HTMLDivElement>();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 1000, height: 800 }),
    );
    render(
      <div ref={containerRef} onDoubleClick={onDoubleClick}>
        <AgentOpenButton
          open={false}
          onToggle={onToggle}
          avatarConfig={DEFAULT_AGENT_AVATAR_CONFIG}
          rightInset={0}
          canvasSurfaceTheme="light"
          containerRef={containerRef}
        />
      </div>,
    );
    const button = screen.getByRole("button", { name: /打开 Agent 面板/ });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.querySelector('[data-state="default"]')).not.toBeNull();
    const initial = button.style.transform;
    const move = () => {
      fireEvent.pointerDown(button, {
        pointerId: 1,
        button: 0,
        clientX: 900,
        clientY: 50,
      });
      fireEvent.pointerMove(button, {
        pointerId: 1,
        clientX: 300,
        clientY: 200,
      });
      expect(button.style.transform).not.toBe(initial);
    };
    move();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(button, { pointerId: 1 });
    fireEvent.click(button, { detail: 1 });
    expect(onToggle).not.toHaveBeenCalled();
    expect(button.style.transform).toBe(initial);
    move();
    fireEvent.pointerUp(button, { pointerId: 1 });
    expect(button.style.transform).not.toBe(initial);
    act(() => probes.reset?.());
    expect(button.style.transform).toBe(initial);
    fireEvent.doubleClick(button);
    expect(onDoubleClick).not.toHaveBeenCalled();
    button.focus();
    await userEvent.keyboard("{Enter} ");
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it("unmounts the bot when a mobile drawer blocks the canvas", () => {
    probes.breakpoint = "mobile";
    const containerRef = createRef<HTMLDivElement>();
    render(
      <div ref={containerRef}>
        <AgentOpenButton
          open
          overlayBlocked
          onToggle={vi.fn()}
          avatarConfig={DEFAULT_AGENT_AVATAR_CONFIG}
          rightInset={0}
          canvasSurfaceTheme="dark"
          containerRef={containerRef}
        />
      </div>,
    );
    expect(screen.queryByRole("button", { name: /Agent 面板/ })).toBeNull();
  });
});
