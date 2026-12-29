"use client";

import React, { useMemo } from "react";

import type { Message } from "../../hooks/use-chat-sessions";
import { ChatMessage } from "../chat-message";
import { MessageErrorBoundary } from "./message-error-boundary";
import type { TurnDisclosureStore } from "./turn-disclosure-store";

const MessageGroup = React.memo(
  function MessageGroup({
    messages,
    isStreaming,
    accessToken,
    isLatest,
    onRetry,
    onQuote,
    onApplySuggestion,
    disclosureStore,
    sessionId,
  }: {
    disclosureStore?: TurnDisclosureStore | undefined;
    sessionId?: string | null | undefined;
    messages: Message[];
    isStreaming: boolean;
    accessToken?: string;
    isLatest: boolean;
    onRetry?: () => void;
    onQuote?: (text: string) => void;
    onApplySuggestion?: (text: string) => void;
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
            turnKey={`${sessionId ?? ""}:${first.clientKey ?? first.id}`}
            disclosureStore={disclosureStore}
            role={first.role}
            contentBlocks={contentBlocks}
            suggestionBlocks={last?.contentBlocks ?? first.contentBlocks}
            isStreaming={isStreaming}
            {...(accessToken ? { accessToken } : {})}
            {...(last?.startTime != null
              ? { startTime: last.startTime }
              : first.startTime != null
                ? { startTime: first.startTime }
                : {})}
            {...(last?.createdAt ? { createdAt: last.createdAt } : {})}
            {...(last?.activityMeta ? { activityMeta: last.activityMeta } : {})}
            isLatest={isLatest}
            {...(onApplySuggestion ? { onApplySuggestion } : {})}
            {...(onRetry ? { onRetry } : {})}
            {...(onQuote ? { onQuote } : {})}
          />
        </MessageErrorBoundary>
      </div>
    );
  },
  (previous, next) =>
    previous.sessionId === next.sessionId &&
    previous.disclosureStore === next.disclosureStore &&
    previous.isStreaming === next.isStreaming &&
    previous.accessToken === next.accessToken &&
    previous.isLatest === next.isLatest &&
    previous.onQuote === next.onQuote &&
    previous.onApplySuggestion === next.onApplySuggestion &&
    previous.onRetry === next.onRetry &&
    previous.messages.length === next.messages.length &&
    previous.messages.every(
      (message, index) => message === next.messages[index],
    ),
);

export function MessageThread({
  messages,
  streaming,
  accessToken,
  onRetryMessage,
  onQuote,
  onApplySuggestion,
  disclosureStore,
  sessionId,
}: {
  disclosureStore?: TurnDisclosureStore | undefined;
  sessionId?: string | null | undefined;
  messages: Message[];
  streaming: boolean;
  accessToken?: string;
  onRetryMessage?: (id: string) => void;
  onQuote?: (text: string) => void;
  onApplySuggestion?: (text: string) => void;
}) {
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
  const latestAssistantId = [...messages]
    .reverse()
    .find((message) => message.role === "assistant")?.id;

  return groups.map((group, index) => {
    const first = group[0];
    if (!first) return null;
    return (
      <MessageGroup
        key={first.clientKey ?? first.id}
        disclosureStore={disclosureStore}
        sessionId={sessionId}
        messages={group}
        isStreaming={
          streaming && first.role === "assistant" && index === groups.length - 1
        }
        isLatest={
          first.role === "assistant" &&
          group.some(({ id }) => id === latestAssistantId)
        }
        {...(accessToken ? { accessToken } : {})}
        {...(onRetryMessage ? { onRetry: () => onRetryMessage(first.id) } : {})}
        {...(onQuote ? { onQuote } : {})}
        {...(onApplySuggestion ? { onApplySuggestion } : {})}
      />
    );
  });
}
