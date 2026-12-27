// Adapted from stablyai/orca (src/renderer/src/components/bots/settings-view/BotSettingsView.tsx @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import {
  type BotSettingsTab,
  ZoraBotSettingsSection,
  botSettingsTitles,
} from "@/components/bot/zora-bot-settings-section";
import type { CanvasImageItem } from "@/lib/canvas-transform";
import { ArrowLeft, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export function BotQuickDrawer({
  token,
  canvasId,
  images,
  onClose,
  onFocusCanvasNode,
}: {
  token: string;
  canvasId: string;
  images: CanvasImageItem[];
  onClose: () => void;
  onFocusCanvasNode?: ((id: string) => void) | undefined;
}) {
  const [tab, setTab] = useState<BotSettingsTab>("home");
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (tab !== "home") backRef.current?.focus();
  }, [tab]);
  return (
    <div
      className="absolute inset-0 z-20 flex flex-col bg-card"
      data-bot-quick-drawer
    >
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            ref={backRef}
            type="button"
            aria-label={tab === "home" ? "返回对话" : "返回设置首页"}
            title={tab === "home" ? "返回对话" : "返回设置首页"}
            className="rounded-lg p-2 hover:bg-foreground/[0.08]"
            onClick={tab === "home" ? onClose : () => setTab("home")}
          >
            <ArrowLeft className="size-4" />
          </button>
          <div className="flex items-center gap-2 text-sm">
            <button
              type="button"
              className="rounded text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              onClick={tab === "home" ? onClose : () => setTab("home")}
            >
              {tab === "home" ? "对话" : "Zora 助手"}
            </button>
            <span aria-hidden="true">/</span>
            <strong className="font-medium">
              {tab === "home" ? "Zora 助手" : botSettingsTitles[tab]}
            </strong>
          </div>
        </div>
        <button
          type="button"
          aria-label="关闭"
          className="rounded-lg p-2 hover:bg-foreground/[0.08]"
          onClick={onClose}
        >
          <X className="size-4" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ZoraBotSettingsSection
          token={token}
          initialCanvasId={canvasId}
          images={images}
          onFocusCanvasNode={onFocusCanvasNode}
          drawerTab={tab}
          onDrawerTabChange={setTab}
        />
      </div>
      <a
        className="border-t border-border px-4 py-3 text-sm hover:bg-foreground/[0.08]"
        href="/settings?tab=agent"
      >
        打开完整 Zora 助手设置
      </a>
    </div>
  );
}
