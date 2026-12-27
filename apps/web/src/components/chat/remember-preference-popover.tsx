"use client";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { useAuth } from "@/lib/auth-context";
import { botApi } from "@/lib/bot-api";
import { Popover } from "@base-ui/react/popover";
import {
  BOT_MEMORY_CATEGORIES,
  BOT_MEMORY_CATEGORY_LABELS,
  type BotMemoryCategory,
  type BotMemoryScope,
} from "@zora/shared";
import { BookmarkPlus } from "lucide-react";
import { useState } from "react";
import { useChatCanvasActions } from "./chat-canvas-actions-context";

export function RememberPreferencePopover({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState("");
  const [scope, setScope] = useState<BotMemoryScope>("global");
  const [category, setCategory] = useState<BotMemoryCategory>("aesthetic");
  const [error, setError] = useState("");
  const actions = useChatCanvasActions();
  const { session } = useAuth();
  return (
    <Popover.Root
      open={open}
      onOpenChange={(value) => {
        if (value) {
          setContent(
            (window.getSelection()?.toString().trim() || text).slice(0, 280),
          );
          setError("");
        }
        setOpen(value);
      }}
    >
      <Popover.Trigger
        aria-label="记住这条偏好"
        title="记住这条偏好"
        onMouseDown={(event) => event.preventDefault()}
        className="rounded p-1 text-muted-foreground hover:bg-foreground/10"
      >
        <BookmarkPlus className="size-3.5" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={{ top: 8, left: 8, right: 8, bottom: 40 }}
          className="z-[9990]"
          data-native-chat-portal="true"
        >
          <Popover.Popup className="flex max-h-[min(80vh,var(--available-height))] w-[min(320px,calc(100vw-24px))] flex-col gap-3 overflow-auto rounded-xl border border-border bg-popover p-3 text-sm text-foreground shadow-xl outline-none">
            <Popover.Title className="font-semibold">
              记住这条偏好
            </Popover.Title>
            <Popover.Description className="text-xs text-muted-foreground">
              确认内容和保存位置后再写入记忆。
            </Popover.Description>
            <textarea
              aria-label="偏好内容"
              maxLength={280}
              className="min-h-24 rounded-lg border border-border bg-background p-2"
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
            <DropdownSelect
              neutral
              label="保存位置"
              value={scope}
              onValueChange={setScope}
              options={[
                { value: "global", label: "全局记忆" },
                ...(actions?.canvasId
                  ? [{ value: "project" as const, label: "当前项目" }]
                  : []),
              ]}
            />
            <DropdownSelect
              neutral
              label="记忆分类"
              value={category}
              onValueChange={setCategory}
              options={BOT_MEMORY_CATEGORIES.map((value) => ({
                value,
                label: BOT_MEMORY_CATEGORY_LABELS[value],
              }))}
            />
            {error && <p role="alert">{error}</p>}
            <div className="flex justify-end gap-3">
              <Popover.Close>取消</Popover.Close>
              <button
                type="button"
                disabled={!content.trim()}
                className="rounded-lg bg-foreground px-3 py-2 text-background disabled:opacity-50"
                onClick={async () => {
                  try {
                    await botApi.addMemory(session.access_token, {
                      scope,
                      ...(scope === "project" && actions?.canvasId
                        ? { canvasId: actions.canvasId }
                        : {}),
                      category,
                      content,
                    });
                    await actions?.onRefreshBotMemory?.();
                    setOpen(false);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : "保存失败");
                  }
                }}
              >
                保存记忆
              </button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
