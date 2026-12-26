// Adapted from stablyai/orca (native-chat module @ 6c9fe0e2), MIT License, Copyright (c) 2026 Lovecast Inc.
import type React from "react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
export function NativeChatPickerPopover({
  children,
  anchorRef,
}: {
  children: React.ReactNode;
  anchorRef?: React.RefObject<HTMLElement | null>;
}) {
  if (typeof document === "undefined") return null;
  return (
    <NativeChatPickerPortal {...(anchorRef ? { anchorRef } : {})}>
      {children}
    </NativeChatPickerPortal>
  );
}
function NativeChatPickerPortal({
  children,
  anchorRef,
}: {
  children: React.ReactNode;
  anchorRef?: React.RefObject<HTMLElement | null>;
}) {
  const [position, setPosition] = useState<React.CSSProperties>({
    left: 8,
    top: 8,
    width: 256,
    maxHeight: 288,
  });
  useEffect(() => {
    const updatePosition = () => {
      const anchor =
        anchorRef?.current ??
        document.querySelector<HTMLElement>(
          ".native-chat-scope [contenteditable]",
        );
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const maxHeight = Math.max(
        0,
        Math.min(288, rect.top - 14, window.innerHeight - 44),
      );
      const top = rect.top - maxHeight - 6;
      const width = Math.min(rect.width, window.innerWidth - 16);
      setPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        top,
        width,
        maxHeight,
      });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    const keydown = (event: KeyboardEvent) => {
      if (
        !["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(
          event.key,
        ) ||
        event.isComposing
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest("[data-native-chat-portal]")
      )
        return;
      const root = document.querySelector<HTMLElement>(
        "[data-native-chat-portal]",
      );
      const options = root
        ? [...root.querySelectorAll<HTMLButtonElement>("button")]
        : [];
      if (!options.length) return;
      event.preventDefault();
      if (event.key === "Escape") {
        (document.activeElement as HTMLElement)?.blur();
        return;
      }
      const current = options.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      if (event.key === "Enter" || event.key === "Tab") {
        options[Math.max(0, current)]?.click();
        return;
      }
      options[
        (current < 0
          ? 0
          : current + (event.key === "ArrowUp" ? -1 : 1) + options.length) %
          options.length
      ]?.focus();
    };
    document.addEventListener("keydown", keydown, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      document.removeEventListener("keydown", keydown, true);
    };
  }, [anchorRef]);
  return createPortal(
    <div
      data-native-chat-portal="true"
      className="native-chat-scope fixed z-[9990] overflow-y-auto rounded-lg border border-border bg-popover shadow-md"
      style={position}
      tabIndex={-1}
    >
      {children}
    </div>,
    document.body,
  );
}
