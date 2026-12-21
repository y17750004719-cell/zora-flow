"use client";

import type { WebReferenceImage } from "@zora/shared";
import { type ReactNode, createContext, useContext } from "react";

export type AddWebImageToCanvas = (image: WebReferenceImage) => Promise<void>;
type ChatCanvasActions = {
  onAddWebImageToCanvas?: AddWebImageToCanvas | undefined;
  sessionId: string | null;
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
