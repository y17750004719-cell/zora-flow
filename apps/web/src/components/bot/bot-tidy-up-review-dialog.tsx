// Adapted from stablyai/orca (src/renderer/src/components/bots/soul-memory/BotTidyUpReview.tsx @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { TidyUpOperation, TidyUpProposal } from "@zora/shared";
import { useEffect, useRef, useState } from "react";

export function BotTidyUpReviewDialog({
  proposal,
  onClose,
  onApply,
  error,
}: {
  proposal: TidyUpProposal | null;
  onClose: () => void;
  onApply: (operations: TidyUpOperation[]) => Promise<void>;
  error?: string;
}) {
  const [selected, setSelected] = useState<boolean[]>([]);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(
    () =>
      setSelected(
        proposal?.operations.map(
          (op) => op.selectedByDefault && !op.touchesManual,
        ) ?? [],
      ),
    [proposal],
  );
  return (
    <Dialog
      open={!!proposal}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      {proposal && (
        <DialogContent
          className="z-[9999] max-h-[calc(100vh-80px)] overflow-y-auto sm:max-w-2xl"
          initialFocus={cancelRef}
        >
          <DialogHeader>
            <DialogTitle>审阅记忆整理</DialogTitle>
            <DialogDescription>
              {proposal.summary} · {proposal.stats.beforeCount} →{" "}
              {proposal.stats.afterCount} 条
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {proposal.operations.map((op, index) => (
              <label
                key={`${op.op}-${index}`}
                className="flex gap-3 rounded-lg border border-border p-3"
              >
                <input
                  type="checkbox"
                  className="accent-foreground"
                  checked={!!selected[index]}
                  onChange={(event) =>
                    setSelected((previous) =>
                      previous.map((value, i) =>
                        i === index ? event.target.checked : value,
                      ),
                    )
                  }
                />
                <span>
                  <strong>
                    {
                      {
                        merge: "合并",
                        retire: "归档",
                        demote: "拆入主题",
                        reclassify: "分类",
                      }[op.op]
                    }
                  </strong>{" "}
                  {op.reason}
                  {op.touchesManual && (
                    <span className="block font-medium">
                      涉及手工记忆，默认不选
                    </span>
                  )}
                  {op.op === "demote" && (
                    <span className="block text-xs text-muted-foreground">
                      目标主题：{op.topicTitle}
                    </span>
                  )}
                  {op.op === "merge" && op.mergedContent && (
                    <span className="block text-xs text-muted-foreground">
                      合并后：{op.mergedContent}
                    </span>
                  )}
                  {op.op === "retire" && op.note && (
                    <span className="block text-xs text-muted-foreground">
                      {op.note}
                    </span>
                  )}
                </span>
              </label>
            ))}
          </div>
          <div className="space-y-2 text-sm">
            {proposal.diffs.removed.map((item) => (
              <p key={item.id}>
                移除：{item.line}（{item.reason}）
              </p>
            ))}
            {proposal.diffs.modified.map((item) => (
              <p key={item.id}>
                修改：{item.before} → {item.after}
              </p>
            ))}
            {proposal.diffs.added.map((item, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: Diff order is stable for this proposal.
              <p key={index}>
                新增：{item.line}（{item.reason}）
              </p>
            ))}
            {proposal.diffs.topicChanges.map((item) => (
              <p key={item.slug}>
                主题 {item.slug}：{item.appendedLines.join("；")}
              </p>
            ))}
          </div>
          {error && <p role="alert">{error}</p>}
          <DialogFooter>
            <button
              type="button"
              ref={cancelRef}
              className="rounded-lg border border-border px-4 py-2"
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy || !selected.some(Boolean)}
              className="rounded-lg bg-foreground px-4 py-2 text-background disabled:opacity-50"
              onClick={async () => {
                setBusy(true);
                try {
                  await onApply(
                    proposal.operations.filter((_, i) => selected[i]),
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              应用所选
            </button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
