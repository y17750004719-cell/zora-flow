"use client";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { botApi } from "@/lib/bot-api";
import type { BotHistorySnapshotMeta } from "@zora/shared";
import { useState } from "react";

export function BotHistoryPanel({
  token,
  snapshots,
  refresh,
  report,
}: {
  token: string;
  snapshots: BotHistorySnapshotMeta[];
  refresh: () => Promise<void>;
  report: (error: unknown) => void;
}) {
  const [preview, setPreview] = useState<Awaited<
    ReturnType<typeof botApi.snapshot>
  > | null>(null);
  const { confirm, dialog } = useConfirmDialog();
  return (
    <div className="space-y-3 rounded-xl border border-border/70 bg-card/50 p-5">
      {snapshots.map((snapshot) => (
        <div
          key={snapshot.id}
          className="rounded-lg border border-border p-3 text-sm"
        >
          <p>
            {snapshot.summary} · {new Date(snapshot.createdAt).toLocaleString()}
          </p>
          <div className="mt-2 flex gap-3">
            <button
              type="button"
              onClick={async () => {
                try {
                  setPreview(await botApi.snapshot(token, snapshot.id));
                } catch (error) {
                  report(error);
                }
              }}
            >
              预览
            </button>
            <button
              type="button"
              onClick={async () => {
                if (
                  !(await confirm({
                    neutral: true,
                    title: "恢复此快照？",
                    description: "当前内容将被替换，恢复前会创建新快照。",
                    confirmLabel: "恢复",
                  }))
                )
                  return;
                try {
                  await botApi.restore(token, snapshot.id);
                  setPreview(null);
                  await refresh();
                } catch (error) {
                  report(error);
                }
              }}
            >
              恢复
            </button>
          </div>
        </div>
      ))}
      {preview && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <div className="flex justify-between">
            <strong>快照预览</strong>
            <button type="button" onClick={() => setPreview(null)}>
              关闭
            </button>
          </div>
          {Object.entries(preview.files).map(([path, content]) => (
            <div key={path}>
              <p className="text-sm font-medium">{path}</p>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-xs">
                {content ?? "（文件不存在）"}
              </pre>
            </div>
          ))}
        </div>
      )}
      {dialog}
    </div>
  );
}
