import type { ContentBlock, MessageMention } from "@zora/shared";
import type React from "react";

export interface RichTextInputProps {
  value?: string;
  onChange: (value: string) => void;
  onAtQuery?: ((query: string | null) => void) | undefined;
  onSlashQuery?: ((query: string | null) => void) | undefined;
  onInlineBlocksChange?: ((blocks: ContentBlock[]) => void) | undefined;
  onKeyDown?: ((e: React.KeyboardEvent) => void) | undefined;
  onPaste?: ((e: React.ClipboardEvent) => void) | undefined;
  onMentionsChange?: ((mentions: MessageMention[]) => void) | undefined;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
}
