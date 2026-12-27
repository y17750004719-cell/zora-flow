// Adapted from stablyai/orca (src/renderer/src/components/settings/bots/BotSoulEditor.tsx @ 01a1c30f7c14377447543bff090d305c3462111c), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import type { BotSoul } from "@/lib/bot-api";
import {
  BOT_BUDGET,
  BOT_PERSONA_PRESETS,
  type BotPersonaPresetId,
} from "@zora/shared";
import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";

export function BotSoulEditorPanel({
  soul,
  save,
  preset,
}: {
  soul: BotSoul;
  save: (content: string, updatedAt: string) => Promise<boolean>;
  preset: (id: BotPersonaPresetId) => Promise<void>;
}) {
  const [content, setContent] = useState(soul.content);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const { confirm, dialog } = useConfirmDialog();
  useEffect(() => setContent(soul.content), [soul.content]);
  const bytes = new TextEncoder().encode(content).length;
  async function applyPreset(id: BotPersonaPresetId) {
    if (
      !(await confirm({
        neutral: true,
        title: "套用人格预设？",
        description: "当前灵魂内容将被替换，系统会先创建快照。",
        confirmLabel: "套用",
      }))
    )
      return;
    setBusy(true);
    try {
      await preset(id);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {BOT_PERSONA_PRESETS.map((item) => (
          <button
            type="button"
            key={item.id}
            className="rounded-full border border-border px-3 py-2 text-sm hover:bg-foreground/5 aria-pressed:bg-foreground/10"
            aria-pressed={soul.personaPresetId === item.id}
            disabled={busy}
            onClick={() => void applyPreset(item.id)}
          >
            {item.name}
          </button>
        ))}
      </div>
      <div className="overflow-hidden rounded-[10px] bg-foreground/[0.035]">
        <div className="flex h-10 items-center justify-between border-b border-border/60 px-3 text-xs">
          <code>SOUL.md</code>
          <span className="text-muted-foreground">
            {editing ? "编辑" : "阅读预览"}
          </span>
        </div>
        <div className="space-y-4 p-4">
          {editing ? (
            <>
              <label className="block text-sm font-medium" htmlFor="bot-soul">
                灵魂说明
              </label>
              <textarea
                id="bot-soul"
                className="min-h-64 w-full rounded-lg border border-border bg-background p-3 text-sm"
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
              <div className="flex items-center justify-between text-sm">
                <span>
                  {content.length} 字 · {bytes} / {BOT_BUDGET.SOUL_MAX_BYTES}{" "}
                  字节
                  {bytes > BOT_BUDGET.SOUL_MAX_BYTES && "，超出上限"}
                </span>
                <button
                  type="button"
                  className="rounded-lg bg-foreground px-4 py-2 text-background disabled:opacity-50"
                  disabled={
                    busy ||
                    bytes > BOT_BUDGET.SOUL_MAX_BYTES ||
                    content === soul.content
                  }
                  onClick={async () => {
                    setBusy(true);
                    try {
                      if (await save(content, soul.updatedAt))
                        setEditing(false);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  保存
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setContent(soul.content);
                  setEditing(false);
                }}
              >
                取消
              </button>
            </>
          ) : (
            <div className="space-y-3">
              <div className="min-h-40 whitespace-pre-wrap text-sm [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:font-semibold [&_li]:ml-4 [&_li]:list-disc">
                <ReactMarkdown>{soul.content || "暂无灵魂说明"}</ReactMarkdown>
              </div>
              <p className="text-sm text-muted-foreground">
                {bytes} / {BOT_BUDGET.SOUL_MAX_BYTES} 字节
              </p>
              <button
                type="button"
                className="rounded-lg border border-border px-3 py-2 text-sm"
                onClick={() => setEditing(true)}
              >
                编辑
              </button>
            </div>
          )}
        </div>
      </div>
      {dialog}
    </div>
  );
}
