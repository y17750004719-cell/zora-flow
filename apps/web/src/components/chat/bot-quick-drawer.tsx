// Adapted from stablyai/orca (src/renderer/src/components/bots/settings-view/BotSettingsView.tsx @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { ZoraBotSettingsSection } from "@/components/bot/zora-bot-settings-section";
import type { CanvasImageItem } from "@/lib/canvas-transform";
import { X } from "lucide-react";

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
  return (
    <div
      className="absolute inset-0 z-20 flex flex-col bg-card"
      data-bot-quick-drawer
    >
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <strong>Zora 助手设置</strong>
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
          onNavigate={() => {
            window.location.href = "/settings?tab=agents";
          }}
        />
      </div>
      <a
        className="border-t border-border px-4 py-3 text-sm hover:bg-foreground/[0.08]"
        href={`/settings?tab=agent&canvasId=${encodeURIComponent(canvasId)}`}
      >
        打开完整 Zora 助手设置
      </a>
    </div>
  );
}
