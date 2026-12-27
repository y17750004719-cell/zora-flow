// Adapted from stablyai/orca (src/renderer/src/components/settings/bots/BotMemoryList.tsx @ 01a1c30f7c14377447543bff090d305c3462111c), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import {
  BOT_MEMORY_CATEGORIES,
  BOT_MEMORY_CATEGORY_LABELS,
  type BotMemoryCategory,
  type BotMemoryItem,
  type BotMemoryScope,
} from "@zora/shared";
import { useState } from "react";

type Group = {
  items: BotMemoryItem[];
  count: number;
  limit: number;
  overflow: number;
};
export function BotMemoryListPanel({
  group,
  scope,
  canvasId,
  add,
  edit,
  remove,
  move,
  tidy,
}: {
  group: Group;
  scope: BotMemoryScope;
  canvasId?: string | undefined;
  add: (category: BotMemoryCategory, content: string) => Promise<boolean>;
  edit: (
    id: string,
    category: BotMemoryCategory,
    content: string,
  ) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  move: (id: string) => Promise<boolean>;
  tidy: () => Promise<void>;
}) {
  const [category, setCategory] = useState<BotMemoryCategory>("fact");
  const [filter, setFilter] = useState<string>("all");
  const [content, setContent] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { confirm, dialog } = useConfirmDialog();
  const options = BOT_MEMORY_CATEGORIES.map((value) => ({
    value,
    label: BOT_MEMORY_CATEGORY_LABELS[value],
  }));
  async function submit() {
    setBusy(true);
    try {
      const saved = editing
        ? await edit(editing, category, content)
        : await add(category, content);
      if (saved) {
        setContent("");
        setEditing(null);
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      {!editing && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background p-2 shadow-xs">
          <DropdownSelect
            neutral
            label="记忆分类"
            value={category}
            onValueChange={setCategory}
            options={options}
          />
          <input
            aria-label="记忆内容"
            maxLength={280}
            placeholder="记住新的偏好或事实…"
            className="min-w-32 flex-1 bg-transparent px-2 py-1 text-sm outline-none"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.nativeEvent.isComposing &&
                content.trim() &&
                !busy
              )
                void submit();
            }}
          />
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded-lg bg-foreground px-3 py-2 text-sm text-background disabled:opacity-50"
              disabled={!content.trim() || busy}
              onClick={() => void submit()}
            >
              新增记忆
            </button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">
          <code className="mr-3 text-xs text-muted-foreground">MEMORY.md</code>
          {group.count} / {group.limit} 条
          {group.count >= group.limit && "，已达到建议数量"}
        </span>
        <button
          type="button"
          className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-foreground/5"
          onClick={() => void tidy()}
        >
          整理记忆
        </button>
      </div>
      <div className="flex flex-wrap gap-1" aria-label="筛选分类">
        {[{ value: "all", label: "全部分类" }, ...options].map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={filter === option.value}
            className="rounded-full px-3 py-1 text-xs hover:bg-foreground/5 aria-pressed:bg-foreground/10"
            onClick={() => setFilter(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      {group.items.filter(
        (item) => filter === "all" || item.category === filter,
      ).length === 0 && (
        <p className="py-4 text-center text-sm text-muted-foreground">
          暂无记忆
        </p>
      )}
      <ul className="overflow-hidden rounded-[10px] bg-foreground/[0.035] [&>li+li]:border-t [&>li+li]:border-border/60">
        {group.items
          .filter((item) => filter === "all" || item.category === filter)
          .map((item) => (
            <li
              key={item.id}
              className="p-3 text-sm hover:bg-foreground/[0.04]"
            >
              {editing === item.id ? (
                <div className="space-y-2">
                  <DropdownSelect
                    neutral
                    label="编辑分类"
                    value={category}
                    onValueChange={setCategory}
                    options={options}
                  />
                  <input
                    aria-label="编辑记忆内容"
                    maxLength={280}
                    className="w-full rounded border border-border bg-background p-2"
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={!content.trim() || busy}
                    onClick={() => void submit()}
                  >
                    保存
                  </button>{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(null);
                      setContent("");
                    }}
                  >
                    取消编辑
                  </button>
                </div>
              ) : (
                <p>{item.content}</p>
              )}
              <p className="mt-1 text-xs text-muted-foreground">
                {BOT_MEMORY_CATEGORY_LABELS[item.category]} ·{" "}
                {item.source === "manual" ? "手工" : "助手"}
              </p>
              <div className="mt-2 flex gap-1">
                <button
                  type="button"
                  className="rounded-md px-2 py-1 hover:bg-foreground/[0.08]"
                  onClick={() => {
                    setEditing(item.id);
                    setContent(item.content);
                    setCategory(item.category);
                  }}
                >
                  编辑
                </button>
                {canvasId && (
                  <button
                    type="button"
                    className="rounded-md px-2 py-1 hover:bg-foreground/[0.08]"
                    onClick={() => void move(item.id)}
                  >
                    迁至{scope === "global" ? "项目" : "全局"}
                  </button>
                )}
                <button
                  type="button"
                  className="rounded-md px-2 py-1 hover:bg-foreground/[0.08]"
                  onClick={async () => {
                    if (
                      await confirm({
                        neutral: true,
                        title: "删除这条记忆？",
                        description: item.content,
                        confirmLabel: "删除",
                        destructive: true,
                      })
                    )
                      await remove(item.id);
                  }}
                >
                  删除
                </button>
              </div>
            </li>
          ))}
      </ul>
      {dialog}
    </div>
  );
}
