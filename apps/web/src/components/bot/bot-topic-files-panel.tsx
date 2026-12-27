// Adapted from stablyai/orca (src/renderer/src/components/bots/settings-view/BotMemoryTopicFiles.tsx @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { type BotTopic, botApi } from "@/lib/bot-api";
import { ApiApplicationError } from "@/lib/server-api/client";
import { useState } from "react";

export function BotTopicFilesPanel({
  token,
  topics,
  refresh,
  report,
}: {
  token: string;
  topics: BotTopic[];
  refresh: () => Promise<void>;
  report: (error: unknown) => void;
}) {
  const [slug, setSlug] = useState("");
  const [content, setContent] = useState("");
  const [readOnlyArchive, setReadOnlyArchive] = useState(false);
  const [editing, setEditing] = useState(false);
  const { confirm, dialog } = useConfirmDialog();
  async function open(name: string) {
    try {
      const topic = await botApi.topic(token, name);
      setReadOnlyArchive(name === "archive");
      setSlug(name);
      setContent(topic.content);
      setEditing(true);
    } catch (error) {
      if (
        name === "archive" &&
        error instanceof ApiApplicationError &&
        error.code === "topic_not_found"
      ) {
        setReadOnlyArchive(true);
        setSlug(name);
        setContent("");
        setEditing(true);
      } else report(error);
    }
  }
  return (
    <div className="space-y-3 rounded-xl border border-border/70 bg-card/50 p-5">
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded-lg border border-border px-3 py-2 text-sm"
          onClick={() => {
            setReadOnlyArchive(false);
            setSlug("");
            setContent("");
            setEditing(true);
          }}
        >
          新建主题
        </button>
        <button
          type="button"
          className="rounded-lg border border-border px-3 py-2 text-sm"
          onClick={() => void open("archive")}
        >
          查看归档
        </button>
      </div>
      {topics.map((topic) => (
        <div
          key={topic.slug}
          className="flex items-center justify-between rounded-lg border border-border p-3 text-sm"
        >
          <button type="button" onClick={() => void open(topic.slug)}>
            {topic.slug}.md · {topic.lines} 行 · {topic.bytes} 字节
          </button>
          <button
            type="button"
            onClick={async () => {
              if (
                !(await confirm({
                  neutral: true,
                  title: "删除主题？",
                  description: topic.slug,
                  confirmLabel: "删除",
                  destructive: true,
                }))
              )
                return;
              try {
                await botApi.deleteTopic(token, topic.slug);
                await refresh();
              } catch (error) {
                report(error);
              }
            }}
          >
            删除
          </button>
        </div>
      ))}
      {editing && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <label className="block text-sm">
            主题名称
            <input
              aria-label="主题名称"
              disabled={readOnlyArchive}
              className="ml-2 rounded-lg border border-border bg-background p-2"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
          </label>
          <textarea
            aria-label="主题内容"
            readOnly={readOnlyArchive}
            className="min-h-48 w-full rounded-lg border border-border bg-background p-2"
            value={content}
            onChange={(e) => setContent(e.target.value)}
          />
          <div className="flex gap-2">
            {!readOnlyArchive && (
              <button
                type="button"
                className="rounded-lg bg-foreground px-3 py-2 text-background"
                onClick={async () => {
                  try {
                    await botApi.saveTopic(token, slug, content);
                    setEditing(false);
                    await refresh();
                  } catch (error) {
                    report(error);
                  }
                }}
              >
                保存
              </button>
            )}
            <button type="button" onClick={() => setEditing(false)}>
              关闭
            </button>
          </div>
        </div>
      )}
      {dialog}
    </div>
  );
}
