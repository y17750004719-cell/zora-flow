import { useCallback, useEffect, useRef, useState } from "react";

const SIDEBAR_MIN = 300;
export const SIDEBAR_MAX = 600;
const SIDEBAR_KEYBOARD_STEP = 20;

export function useSidebarResize(
  onWidthChange?: (width: number) => void,
  onResizingChange?: (resizing: boolean) => void,
) {
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_MAX);
  const isResizing = useRef(false);
  const stopResizing = useRef<(() => void) | null>(null);
  useEffect(() => () => stopResizing.current?.(), []);
  const clampWidth = useCallback(
    (width: number) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)),
    [],
  );

  useEffect(() => {
    onWidthChange?.(sidebarWidth);
  }, [onWidthChange, sidebarWidth]);

  const handleMouseDown = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      stopResizing.current?.();
      isResizing.current = true;
      onResizingChange?.(true);
      const startX = event.clientX;
      const startWidth = sidebarWidth;
      const handleMouseMove = (moveEvent: MouseEvent) => {
        if (isResizing.current)
          setSidebarWidth(clampWidth(startWidth + startX - moveEvent.clientX));
      };
      const handleMouseUp = () => {
        stopResizing.current = null;
        isResizing.current = false;
        onResizingChange?.(false);
        window.removeEventListener("blur", handleMouseUp);
        document.removeEventListener("mousemove", handleMouseMove);
        document.removeEventListener("mouseup", handleMouseUp);
      };
      stopResizing.current = handleMouseUp;
      window.addEventListener("blur", handleMouseUp);
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
    },
    [clampWidth, sidebarWidth, onResizingChange],
  );

  const handleTouchStart = useCallback(
    (event: React.TouchEvent) => {
      const touch = event.touches[0];
      if (!touch) return;
      stopResizing.current?.();
      isResizing.current = true;
      onResizingChange?.(true);
      const startX = touch.clientX;
      const startWidth = sidebarWidth;
      const handleTouchMove = (moveEvent: TouchEvent) => {
        if (!isResizing.current) return;
        const current = moveEvent.touches[0];
        if (!current) return;
        moveEvent.preventDefault();
        setSidebarWidth(clampWidth(startWidth + startX - current.clientX));
      };
      const handleTouchEnd = () => {
        stopResizing.current = null;
        isResizing.current = false;
        onResizingChange?.(false);
        window.removeEventListener("blur", handleTouchEnd);
        document.removeEventListener("touchmove", handleTouchMove);
        document.removeEventListener("touchend", handleTouchEnd);
        document.removeEventListener("touchcancel", handleTouchEnd);
      };
      stopResizing.current = handleTouchEnd;
      window.addEventListener("blur", handleTouchEnd);
      document.addEventListener("touchmove", handleTouchMove, {
        passive: false,
      });
      document.addEventListener("touchend", handleTouchEnd);
      document.addEventListener("touchcancel", handleTouchEnd);
    },
    [clampWidth, sidebarWidth, onResizingChange],
  );

  const handleResizeKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setSidebarWidth((width) => clampWidth(width + SIDEBAR_KEYBOARD_STEP));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setSidebarWidth((width) => clampWidth(width - SIDEBAR_KEYBOARD_STEP));
      }
    },
    [clampWidth],
  );

  return {
    sidebarWidth,
    sidebarMin: SIDEBAR_MIN,
    sidebarMax: SIDEBAR_MAX,
    handleMouseDown,
    handleTouchStart,
    handleResizeKeyDown,
  };
}
