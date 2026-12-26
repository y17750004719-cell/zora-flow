"use client";

import type { DraftMessage, QueuedMessage } from "@zora/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export const MAX_QUEUE_SIZE = 10;

export function useMessageQueue(scopeKey?: string) {
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  const queueRef = useRef(queue);
  const scopeRef = useRef(scopeKey);
  const scopeChanged = scopeRef.current !== scopeKey;
  if (scopeChanged) {
    scopeRef.current = scopeKey;
    queueRef.current = [];
  }
  useEffect(() => {
    if (scopeChanged) setQueue([]);
  }, [scopeChanged]);
  const visibleQueue = scopeChanged ? [] : queue;

  // Reserve changes synchronously: rapid submissions and effects share one FIFO.
  const update = useCallback((next: QueuedMessage[]) => {
    queueRef.current = next;
    setQueue(next);
  }, []);

  const enqueue = useCallback(
    (draft: DraftMessage) => {
      if (queueRef.current.length >= MAX_QUEUE_SIZE)
        throw new Error(`Queue is full (${MAX_QUEUE_SIZE} messages)`);
      const message: QueuedMessage = {
        ...structuredClone(draft),
        id: crypto.randomUUID(),
        queuedAt: new Date(),
        status: "pending",
      };
      update([...queueRef.current, message]);
      return message.id;
    },
    [update],
  );

  const dequeue = useCallback(() => {
    const first = queueRef.current[0];
    if (!first) return null;
    update(queueRef.current.slice(1));
    return first;
  }, [update]);

  const remove = useCallback(
    (id: string) => {
      update(queueRef.current.filter((message) => message.id !== id));
    },
    [update],
  );

  const clear = useCallback(() => update([]), [update]);
  const moveToFront = useCallback(
    (id: string) => {
      const item = queueRef.current.find((message) => message.id === id);
      if (!item || item.status === "sending") return;
      update([
        item,
        ...queueRef.current.filter((message) => message.id !== id),
      ]);
    },
    [update],
  );

  const updateStatus = useCallback(
    (id: string, status: QueuedMessage["status"]) => {
      update(
        queueRef.current.map((message) =>
          message.id === id ? { ...message, status } : message,
        ),
      );
    },
    [update],
  );

  return useMemo(
    () => ({
      queue: visibleQueue,
      isEmpty: visibleQueue.length === 0,
      length: visibleQueue.length,
      isProcessing: visibleQueue.some(
        (message) => message.status === "sending",
      ),
      enqueue,
      dequeue,
      remove,
      clear,
      moveToFront,
      updateStatus,
    }),
    [visibleQueue, enqueue, dequeue, remove, clear, moveToFront, updateStatus],
  );
}

export type MessageQueueAPI = ReturnType<typeof useMessageQueue>;
