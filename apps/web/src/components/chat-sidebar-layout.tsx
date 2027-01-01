"use client";

import { AnimatePresence, motion } from "framer-motion";
import type {
  ClipboardEvent,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  TouchEvent,
  WheelEvent,
} from "react";

import type { Breakpoint } from "../hooks/use-breakpoint";

const sidebarVariants = {
  closed: {
    opacity: 0,
    transition: { opacity: { duration: 0.15, ease: [0.4, 0, 1, 1] as const } },
  },
  open: {
    opacity: 1,
    transition: {
      width: { duration: 0.3, ease: [0.4, 0, 0.2, 1] as const },
      opacity: { duration: 0.2, ease: [0, 0, 0.2, 1] as const },
    },
  },
};

type ChatSidebarLayoutProps = {
  breakpoint: Breakpoint;
  open: boolean;
  panelContent: ReactNode;
  sidebarWidth: number;
  sidebarMin: number;
  sidebarMax: number;
  onToggle: () => void;
  onMouseDown: (event: MouseEvent<HTMLDivElement>) => void;
  onTouchStart: (event: TouchEvent<HTMLDivElement>) => void;
  onResizeKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
};

export function eventIsolationProps() {
  return {
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) =>
      event.stopPropagation(),
    onKeyUp: (event: KeyboardEvent<HTMLDivElement>) => event.stopPropagation(),
    onCopy: (event: ClipboardEvent<HTMLDivElement>) => event.stopPropagation(),
    onCut: (event: ClipboardEvent<HTMLDivElement>) => event.stopPropagation(),
    onPaste: (event: ClipboardEvent<HTMLDivElement>) => event.stopPropagation(),
    onWheel: (event: WheelEvent<HTMLDivElement>) => event.stopPropagation(),
  };
}

export function ChatSidebarLayout({
  breakpoint,
  open,
  panelContent,
  sidebarWidth,
  sidebarMin,
  sidebarMax,
  onToggle,
  onMouseDown,
  onTouchStart,
  onResizeKeyDown,
}: ChatSidebarLayoutProps) {
  const isolation = eventIsolationProps();
  if (breakpoint !== "desktop") {
    if (!open) return null;
    return (
      <>
        <button
          type="button"
          aria-label="Close chat panel"
          className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px] animate-in fade-in duration-200"
          onClick={onToggle}
        />
        <div
          className={
            breakpoint === "mobile"
              ? "fixed inset-0 z-50 flex flex-col bg-card animate-in slide-in-from-right duration-250"
              : "fixed inset-y-0 right-0 z-50 flex w-[400px] flex-col border-l border-border bg-card shadow-2xl animate-in slide-in-from-right duration-250"
          }
          {...isolation}
        >
          {panelContent}
        </div>
      </>
    );
  }

  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          className="absolute right-0 top-0 z-30 flex h-full shrink-0 overflow-hidden"
          style={{ width: sidebarWidth }}
          initial="closed"
          animate="open"
          exit="closed"
          variants={sidebarVariants}
          {...isolation}
        >
          <motion.div
            className="flex h-full w-full"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ duration: 0.3, ease: [0.4, 0, 0.2, 1] }}
          >
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize chat panel"
              aria-valuenow={sidebarWidth}
              aria-valuemin={sidebarMin}
              aria-valuemax={sidebarMax}
              tabIndex={0}
              className="w-2 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-border/30 active:bg-border/50 outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onMouseDown={onMouseDown}
              onTouchStart={onTouchStart}
              onKeyDown={onResizeKeyDown}
            />
            <div className="flex min-w-0 flex-1 flex-col border-l border-border bg-card">
              {panelContent}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
