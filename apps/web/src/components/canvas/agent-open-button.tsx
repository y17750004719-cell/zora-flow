"use client";

import { AgentBotAvatar } from "@/components/agent-bot-avatar";
import { usePrefersReducedMotion } from "@/components/ui/motif/use-prefers-reduced-motion";
import { useBreakpoint } from "@/hooks/use-breakpoint";
import {
  broadcastAgentBotPositionReset,
  subscribeAgentAvatarChanges,
} from "@/lib/agent-avatar-sync";
import type { AgentAvatarConfig } from "@zora/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AGENT_BOT_DRAG_THRESHOLD_PX,
  AGENT_BOT_POSITION_STORAGE_KEY,
  type BotExclusion,
  type BotPoint,
  clearStoredBotPosition,
  readStoredBotPosition,
  resolveClampedBotPosition,
  toStoredBotPosition,
  writeStoredBotPosition,
} from "./agent-bot-position";

type PositionRef = { current: HTMLElement | null };
const NO_EXCLUSIONS: readonly PositionRef[] = [];

export function AgentOpenButton({
  open,
  onToggle,
  avatarConfig,
  busy = false,
  rightInset,
  overlayBlocked = false,
  canvasSurfaceTheme,
  containerRef,
  exclusionRefs = NO_EXCLUSIONS,
  onOpenAppearanceSettings,
}: {
  open: boolean;
  onToggle: () => void;
  avatarConfig: AgentAvatarConfig;
  busy?: boolean;
  rightInset: number;
  overlayBlocked?: boolean;
  canvasSurfaceTheme: "light" | "dark";
  containerRef: PositionRef;
  exclusionRefs?: readonly PositionRef[];
  onOpenAppearanceSettings?: () => Promise<void>;
}) {
  const breakpoint = useBreakpoint();
  const reducedMotion = usePrefersReducedMotion();
  const [position, setPosition] = useState<BotPoint>({ x: 0, y: 20 });
  const [positionReady, setPositionReady] = useState(false);
  const [transitionReady, setTransitionReady] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: BotPoint;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const exclusionsRef = useRef(exclusionRefs);
  exclusionsRef.current = exclusionRefs;

  const collectExclusions = useCallback(
    (rect: DOMRect): BotExclusion[] =>
      exclusionsRef.current.flatMap(({ current }) => {
        if (!current) return [];
        const box = current.getBoundingClientRect();
        return [
          {
            left: box.left - rect.left - 8,
            top: box.top - rect.top - 8,
            right: box.right - rect.left + 8,
            bottom: box.bottom - rect.top + 8,
          },
        ];
      }),
    [],
  );

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    if (dragRef.current?.moved) return;
    const rect = container.getBoundingClientRect();
    const exclusions = collectExclusions(rect);
    setPosition(
      resolveClampedBotPosition(
        readStoredBotPosition(),
        {
          width: rect.width,
          height: rect.height,
          rightInset,
          size: avatarConfig.size,
        },
        exclusions,
      ),
    );
    setPositionReady(true);
  }, [avatarConfig.size, collectExclusions, containerRef, rightInset]);

  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    if (containerRef.current) observer?.observe(containerRef.current);
    for (const ref of exclusionRefs)
      if (ref.current) observer?.observe(ref.current);
    const unsubscribe = subscribeAgentAvatarChanges({
      onResetPosition: () => {
        clearStoredBotPosition();
        measure();
      },
    });
    const onStorage = (event: StorageEvent) => {
      if (event.key === AGENT_BOT_POSITION_STORAGE_KEY) measure();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("storage", onStorage);
      observer?.disconnect();
      unsubscribe();
    };
  }, [containerRef, exclusionRefs, measure]);

  useEffect(() => {
    if (!positionReady) return;
    // Paint the measured position before enabling movement transitions.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setTransitionReady(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [positionReady]);

  useEffect(() => {
    const cancelDrag = (event: KeyboardEvent) => {
      const drag = dragRef.current;
      if (event.key !== "Escape" || !drag) return;
      dragRef.current = null;
      suppressClickRef.current = true;
      setPosition(drag.origin);
      setDragging(false);
      if (buttonRef.current?.hasPointerCapture(drag.pointerId))
        buttonRef.current.releasePointerCapture(drag.pointerId);
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", cancelDrag, true);
    return () => window.removeEventListener("keydown", cancelDrag, true);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const closeOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(null);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(null);
        buttonRef.current?.focus();
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, [menu]);

  useEffect(() => {
    if (menu)
      menuRef.current
        ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
        ?.focus();
  }, [menu]);

  if (overlayBlocked && breakpoint !== "desktop") return null;
  const bounds = () => {
    const rect = containerRef.current?.getBoundingClientRect();
    return {
      width: rect?.width ?? window.innerWidth,
      height: rect?.height ?? window.innerHeight,
      rightInset,
      size: avatarConfig.size,
    };
  };
  function stop(event: React.SyntheticEvent) {
    event.stopPropagation();
  }

  function onPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    stop(event);
    suppressClickRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: position,
      moved: false,
    };
  }
  function onPointerMove(event: React.PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    stop(event);
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < AGENT_BOT_DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    setDragging(true);
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPosition(
      resolveClampedBotPosition(
        {
          anchorX: "left",
          offsetX: drag.origin.x + dx,
          anchorY: "top",
          offsetY: drag.origin.y + dy,
        },
        {
          width: rect.width,
          height: rect.height,
          rightInset,
          size: avatarConfig.size,
        },
      ),
    );
  }
  function onPointerUp(event: React.PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    stop(event);
    dragRef.current = null;
    if (drag.moved) {
      const rect = containerRef.current?.getBoundingClientRect();
      const currentBounds = bounds();
      const next = resolveClampedBotPosition(
        toStoredBotPosition(position, currentBounds),
        currentBounds,
        rect ? collectExclusions(rect) : [],
      );
      setPosition(next);
      writeStoredBotPosition(toStoredBotPosition(next, bounds()));
      suppressClickRef.current = true;
    }
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function onPointerCancel(event: React.PointerEvent<HTMLButtonElement>) {
    stop(event);
    if (dragRef.current?.moved) setPosition(dragRef.current.origin);
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function onMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      setMenu(null);
      buttonRef.current?.focus();
      return;
    }
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ) ?? [],
    );
    const activeIndex = items.findIndex(
      (item) => item === document.activeElement,
    );
    const lastIndex = items.length - 1;
    if (lastIndex < 0) return;
    const nextIndex =
      event.key === "ArrowDown"
        ? (activeIndex + 1) % items.length
        : event.key === "ArrowUp"
          ? (activeIndex - 1 + items.length) % items.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? lastIndex
              : -1;
    if (nextIndex >= 0) {
      event.preventDefault();
      items[nextIndex]?.focus();
    }
  }
  const label = `${open ? "收起" : "打开"} Agent 面板（可拖拽移动）${busy ? "，Agent 正在处理" : ""}`;
  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls="agent-bot-menu"
        title={label}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        ref={buttonRef}
        onMouseDown={stop}
        onDoubleClick={stop}
        onClick={(event) => {
          stop(event);
          if (!suppressClickRef.current || event.detail === 0) onToggle();
          suppressClickRef.current = false;
        }}
        onContextMenu={(event) => {
          stop(event);
          event.preventDefault();
          const menuWidth = 190;
          const menuHeight = 104;
          setMenu({
            x: Math.max(
              8,
              Math.min(event.clientX, window.innerWidth - menuWidth - 8),
            ),
            y: Math.max(
              8,
              Math.min(event.clientY, window.innerHeight - menuHeight - 8),
            ),
          });
        }}
        className={`nodrag nopan nowheel pointer-events-auto absolute left-0 top-0 z-[28] touch-none overflow-visible rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
        style={{
          width: avatarConfig.size,
          height: avatarConfig.size,
          transform: `translate3d(${position.x}px, ${position.y}px, 0)`,
          transition:
            !transitionReady || dragging || reducedMotion
              ? "none"
              : "transform 200ms ease-out",
          visibility: positionReady ? "visible" : "hidden",
        }}
      >
        <AgentBotAvatar
          config={avatarConfig}
          state={busy ? "working" : "default"}
          size={avatarConfig.size}
          surfaceTheme={canvasSurfaceTheme}
          decorative
          className="pointer-events-none"
        />
      </button>
      {menu && (
        <div
          ref={menuRef}
          id="agent-bot-menu"
          role="menu"
          aria-label="Agent 助手菜单"
          className="fixed z-50 max-h-[calc(100vh-1rem)] min-w-0 max-w-[calc(100vw-1rem)] overflow-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
          style={{
            left: menu.x,
            top: menu.y,
            width: "min(190px, calc(100vw - 16px))",
          }}
          onPointerDown={stop}
          onKeyDown={onMenuKeyDown}
          onWheel={stop}
          onClick={stop}
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={0}
            disabled={!readStoredBotPosition()}
            onClick={() => {
              clearStoredBotPosition();
              broadcastAgentBotPositionReset();
              setMenu(null);
              buttonRef.current?.focus();
              measure();
            }}
            className="block w-full rounded px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-50"
          >
            恢复默认位置
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              setMenu(null);
              buttonRef.current?.focus();
              void onOpenAppearanceSettings?.().catch(() => undefined);
            }}
            className="block w-full rounded px-3 py-2 text-left text-sm hover:bg-accent"
          >
            Bot 外观设置
          </button>
        </div>
      )}
    </>
  );
}
