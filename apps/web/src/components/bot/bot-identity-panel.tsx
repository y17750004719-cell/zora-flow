// Adapted from stablyai/orca (src/renderer/src/components/bots/settings-view/BotNameInlineEdit.tsx and use-bot-picture-paste.ts @ 01a1c30f7c14377447543bff090d305c3462111c), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { type BotProfileResponse, botApi } from "@/lib/bot-api";
import { Pencil } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BotIdentityAvatar } from "./bot-identity-avatar";

function InlineEdit({
  label,
  value,
  maxLength,
  save,
}: {
  label: string;
  value: string;
  maxLength: number;
  save: (value: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  async function commit() {
    if (draft === null || cancelled.current) return;
    const next = draft.trim();
    setDraft(null);
    if ((next || label !== "名称") && next !== value) await save(next);
  }
  return draft === null ? (
    <button
      type="button"
      aria-label={`编辑${label}`}
      onClick={() => {
        cancelled.current = false;
        setDraft(value);
      }}
      className="group flex min-w-0 items-center gap-2 rounded text-left focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="truncate">{value}</span>
      <Pencil className="size-3 text-muted-foreground" />
    </button>
  ) : (
    <input
      aria-label={label}
      ref={(input) => input?.focus()}
      maxLength={maxLength}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          cancelled.current = true;
          setDraft(null);
        }
      }}
      className="w-full rounded border border-border bg-background px-1 outline-ring"
    />
  );
}
export function BotIdentityPanel({
  token,
  profile,
  refresh,
  report,
}: {
  token: string;
  profile: BotProfileResponse;
  refresh: () => Promise<void>;
  report: (error: unknown) => void;
}) {
  const { confirm, dialog } = useConfirmDialog();
  const [menu, setMenu] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const outside = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(false);
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [menu]);
  async function save(patch: Parameters<typeof botApi.updateProfile>[1]) {
    try {
      await botApi.updateProfile(token, patch);
      await refresh();
    } catch (error) {
      report(error);
    }
  }
  const upload = useCallback(
    async (file: File) => {
      try {
        await botApi.uploadAvatar(token, file);
        await refresh();
      } catch (error) {
        report(error);
      }
    },
    [token, refresh, report],
  );
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(target.tagName))
      )
        return;
      const file = [...(event.clipboardData?.files ?? [])].find((item) =>
        item.type.startsWith("image/"),
      );
      if (file) {
        event.preventDefault();
        void upload(file);
      }
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, [upload]);
  return (
    <div className="flex items-center gap-4 rounded-xl bg-foreground/[0.035] p-4">
      <div ref={menuRef} className="relative">
        <button
          type="button"
          aria-label="头像菜单"
          aria-expanded={menu}
          onClick={() => setMenu(!menu)}
          className="flex size-16 items-center justify-center overflow-hidden rounded-2xl bg-foreground/[0.08]"
        >
          <BotIdentityAvatar size={48} imageSize={64} profile={profile} />
        </button>
        {menu && (
          <div className="absolute left-0 top-full z-20 mt-1 min-w-44 rounded-lg border border-border bg-popover p-1 text-sm shadow-lg">
            <button
              type="button"
              className="block w-full rounded px-3 py-2 text-left hover:bg-foreground/5"
              onClick={() => {
                setMenu(false);
                fileRef.current?.click();
              }}
            >
              上传头像
            </button>
            <p className="px-3 py-1 text-xs text-muted-foreground">
              也可粘贴图片，最大 2MB
            </p>
            <button
              type="button"
              className="block w-full rounded px-3 py-2 text-left hover:bg-foreground/5"
              onClick={() => {
                setMenu(false);
                void save({ avatarMode: "ghost" });
              }}
            >
              恢复默认
            </button>
            {profile.profile.customAvatar && (
              <button
                type="button"
                className="block w-full rounded px-3 py-2 text-left hover:bg-foreground/5"
                onClick={async () => {
                  setMenu(false);
                  if (
                    await confirm({
                      neutral: true,
                      title: "删除自定义头像？",
                      description: "此操作会删除已上传的头像。",
                      confirmLabel: "删除",
                      destructive: true,
                    })
                  ) {
                    try {
                      await botApi.deleteAvatar(token);
                      await refresh();
                    } catch (error) {
                      report(error);
                    }
                  }
                }}
              >
                删除自定义头像
              </button>
            )}
          </div>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
            event.target.value = "";
          }}
        />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-lg font-semibold">
          <InlineEdit
            label="名称"
            value={profile.profile.name}
            maxLength={40}
            save={(name) => save({ name })}
          />
        </div>
        <div className="text-sm text-muted-foreground">
          <InlineEdit
            label="职责定位"
            value={profile.profile.tagline}
            maxLength={120}
            save={(tagline) => save({ tagline })}
          />
        </div>
      </div>
      {dialog}
    </div>
  );
}
