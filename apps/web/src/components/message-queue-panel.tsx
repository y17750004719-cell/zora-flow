"use client";

import type { QueuedMessage } from "@zora/shared";
import { motion, useReducedMotion } from "framer-motion";
import { Edit2, X } from "lucide-react";

type MessageQueuePanelProps = {
  queue: QueuedMessage[];
  onRemove: (id: string) => void;
  onEdit: (id: string) => void;
  onClose: () => void;
};

export function MessageQueuePanel({
  queue,
  onRemove,
  onEdit,
  onClose,
}: MessageQueuePanelProps) {
  const reducedMotion = useReducedMotion();
  return (
    <motion.section
      aria-label="Queued messages"
      initial={{ opacity: 0, y: reducedMotion ? 0 : 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: reducedMotion ? 0 : 10 }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="absolute bottom-full left-2 right-2 z-30 mb-2 max-h-64 overflow-y-auto rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
    >
      <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-popover px-3 py-2">
        <h3 className="text-sm font-medium">
          Queued Messages ({queue.length})
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close queue"
          className="rounded p-1 text-muted-foreground hover:text-foreground"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
      <ol className="divide-y divide-border">
        {queue.map((message, index) => (
          <QueueItem
            key={message.id}
            message={message}
            index={index}
            onEdit={() => onEdit(message.id)}
            onRemove={() => onRemove(message.id)}
          />
        ))}
      </ol>
    </motion.section>
  );
}

function QueueItem({
  message,
  index,
  onEdit,
  onRemove,
}: {
  message: QueuedMessage;
  index: number;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const sending = message.status === "sending";
  const text =
    message.text ||
    message.mentions.map((mention) => mention.label).join(", ") ||
    "Image message";
  const preview = text.slice(0, 50) + (text.length > 50 ? "…" : "");
  return (
    <li className="group flex items-start gap-2 px-3 py-3 hover:bg-muted/50">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs text-muted-foreground">
        {index + 1}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm" title={text}>
          {preview}
        </p>
        <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          {message.attachments.length > 0 && (
            <span>
              {message.attachments.length} attachment
              {message.attachments.length === 1 ? "" : "s"}
            </span>
          )}
          {message.mentions.length > 0 && (
            <span>
              {message.mentions.length} mention
              {message.mentions.length === 1 ? "" : "s"}
            </span>
          )}
          {sending && <span>Sending…</span>}
          {message.status === "failed" && (
            <span className="text-destructive">Failed · Queue paused</span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-1 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
        <button
          type="button"
          onClick={onEdit}
          disabled={sending}
          aria-label={`Edit queued message ${index + 1}`}
          className="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-30"
        >
          <Edit2 aria-hidden="true" className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onRemove}
          disabled={sending}
          aria-label={`Remove queued message ${index + 1}`}
          className="rounded p-1 text-muted-foreground hover:text-destructive disabled:opacity-30"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
    </li>
  );
}
