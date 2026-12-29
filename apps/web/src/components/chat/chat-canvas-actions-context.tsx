"use client";

import type { BotMemoryState } from "@/lib/bot-api";
import type { WebReferenceImage } from "@zora/shared";
import { type ReactNode, createContext, useContext } from "react";

export type AddWebImageToCanvas = (image: WebReferenceImage) => Promise<void>;
export function webImageCanvasKey(
  image: Pick<WebReferenceImage, "imageUrl" | "proxyToken">,
) {
  return image.imageUrl || image.proxyToken;
}

type ChatCanvasActions = {
  addedWebImages?: ReadonlySet<string> | undefined;
  onAddWebImageToCanvas?: AddWebImageToCanvas | undefined;
  // biome-ignore lint/suspicious/noConfusingVoidType: legacy callbacks may return void.
  onFocusCanvasNode?: ((id: string) => boolean | void) | undefined;
  sessionId: string | null;
  canvasId?: string;
  botMemoryState?: BotMemoryState | null;
  onRefreshBotMemory?: () => Promise<void>;
  // Resumed turns can contain tools from several stored messages.
  toolMessageIds: ReadonlyMap<string, string>;
};
const ChatCanvasActionsContext = createContext<ChatCanvasActions | null>(null);
export function ChatCanvasActionsProvider({
  value,
  children,
}: { value: ChatCanvasActions; children: ReactNode }) {
  return (
    <ChatCanvasActionsContext.Provider value={value}>
      {children}
    </ChatCanvasActionsContext.Provider>
  );
}
export function useChatCanvasActions() {
  return useContext(ChatCanvasActionsContext);
}
