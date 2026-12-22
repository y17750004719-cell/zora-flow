"use client";

import React, { useMemo } from "react";

import type { Message } from "../../hooks/use-chat-sessions";
import { ChatMessage } from "../chat-message";
import { MessageErrorBoundary } from "./message-error-boundary";

const MessageGroup = React.memo(
  function MessageGroup({
    messages,
    isStreaming,
    accessToken,
  }: {
    messages: Message[];
    isStreaming: boolean;
    accessToken?: string;
  }) {
    const contentBlocks = useMemo(
      () =>
        messages.length === 1
          ? (messages[0]?.contentBlocks ?? [])
          : messages.flatMap((message) => message.contentBlocks),
      [messages],
    );
    const first = messages[0];
    const last = messages.at(-1);
    if (!first) return null;
    return (
      <div data-message-id={first.id} className="min-w-0 w-full">
        <MessageErrorBoundary messageId={first.id}>
          <ChatMessage
            role={first.role}
            contentBlocks={contentBlocks}
            isStreaming={isStreaming}
            {...(accessToken ? { accessToken } : {})}
            {...(last?.startTime != null ? { startTime: last.startTime } : {})}
            {...(last?.activityMeta ? { activityMeta: last.activityMeta } : {})}
          />
        </MessageErrorBoundary>
      </div>
    );
  },
  (previous, next) =>
    previous.isStreaming === next.isStreaming &&
    previous.accessToken === next.accessToken &&
    previous.messages.length === next.messages.length &&
    previous.messages.every(
      (message, index) => message === next.messages[index],
    ),
);

export function MessageThread({
  messages,
  streaming,
  accessToken,
}: { messages: Message[]; streaming: boolean; accessToken?: string }) {
  const groups = useMemo(() => {
    const result: Message[][] = [];
    for (const message of messages) {
      const previous = result.at(-1);
      // A resumed assistant response can span several stored messages.
      if (message.role === "assistant" && previous?.[0]?.role === "assistant")
        previous.push(message);
      else result.push([message]);
    }
    return result;
  }, [messages]);

  return groups.map((group, index) => {
    const first = group[0];
    if (!first) return null;
    return (
      <MessageGroup
        key={first.id}
        messages={group}
        isStreaming={
          streaming && first.role === "assistant" && index === groups.length - 1
        }
        {...(accessToken ? { accessToken } : {})}
      />
    );
  });
}
