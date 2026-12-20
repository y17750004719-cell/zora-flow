"use client";

import type { ContentBlock, MessageMention } from "@zora/shared";
import type React from "react";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { useContenteditable } from "../hooks/use-contenteditable";
import { serializeInlineBlocks } from "../hooks/use-inline-blocks";
import { useMentionTrigger } from "../hooks/use-mention-trigger";
import { useRichTextInputEvents } from "../hooks/use-rich-text-input-events";
import {
  type DeletionSnapshot,
  createMentionNode,
  deleteTriggerBeforeCaret,
  findMentionNode,
  readPlainText,
} from "./rich-text-dom";
import { restoreInlineBlocks } from "./rich-text-draft";
import { RichTextEditorContent } from "./rich-text-editor-content";
import {
  type RichTextHoverPreview,
  RichTextImagePreviews,
  type RichTextLightboxState,
} from "./rich-text-image-previews";
import type { RichTextInputProps } from "./rich-text-input-props";

export interface RichTextInputHandle {
  restoreDraft: (blocks: ContentBlock[]) => void;
  focus: () => void;
  clear: () => void;
  getValue: () => string;
  insertMention: (mention: MessageMention) => void;
  replaceTriggerWithMention: (
    mention: MessageMention,
    trigger: "@" | "/",
  ) => void;
  clearTrigger: (trigger: "@" | "/") => void;
  removeMention: (mentionId: string) => void;
  getMentions: () => MessageMention[];
  getInlineBlocks: () => ContentBlock[];
}

export const RichTextInput = forwardRef<
  RichTextInputHandle,
  RichTextInputProps
>(function RichTextInput(
  {
    onChange,
    onAtQuery,
    onSlashQuery,
    onInlineBlocksChange,
    onKeyDown: externalOnKeyDown,
    onPaste: externalOnPaste,
    onMentionsChange,
    placeholder = "Start typing...",
    disabled = false,
    autoFocus = false,
    className = "",
  },
  ref,
) {
  const contenteditable = useContenteditable();
  const rootRef = contenteditable.editorRef;
  const mentionsRef = useRef<MessageMention[]>([]);
  const composingRef = useRef(false);
  const deletionRef = useRef<DeletionSnapshot | null>(null);
  const breaksBeforeDeletionRef = useRef<Set<Element> | null>(null);
  const lastInputRef = useRef<DeletionSnapshot | null>(null);
  const [preview, setPreview] = useState<RichTextHoverPreview | null>(null);
  const [lightbox, setLightbox] = useState<RichTextLightboxState | null>(null);

  const getInlineBlocks = useCallback(() => {
    const root = rootRef.current;
    return serializeInlineBlocks(root, mentionsRef.current);
  }, [rootRef]);

  const mentionTrigger = useMentionTrigger({
    editorRef: rootRef,
    getRange: contenteditable.getSelectionRange,
    onAtQuery,
    onSlashQuery,
  });

  const notifyChange = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    setPreview(null);
    onChange(readPlainText(root));
    onInlineBlocksChange?.(getInlineBlocks());
    mentionTrigger.check(contenteditable.getSelectionRange());
  }, [
    contenteditable,
    getInlineBlocks,
    mentionTrigger,
    onChange,
    onInlineBlocksChange,
    rootRef,
  ]);

  const setMentions = useCallback(
    (next: MessageMention[]) => {
      mentionsRef.current = next;
      onMentionsChange?.(next);
    },
    [onMentionsChange],
  );

  const rangeForInsertion = useCallback(() => {
    return contenteditable.getSelectionRange();
  }, [contenteditable]);

  const insertNodeAtRange = useCallback(
    (node: Node, range: Range) => {
      const root = rootRef.current;
      if (!root || !root.contains(range.commonAncestorContainer)) return;
      range.deleteContents();
      range.insertNode(node);
      const space = document.createTextNode(" ");
      node.parentNode?.insertBefore(space, node.nextSibling);
      const next = document.createRange();
      next.setStart(space, space.length);
      next.collapse(true);
      contenteditable.focus(next);
    },
    [contenteditable, rootRef],
  );

  const insertMentionAtCursor = useCallback(
    (mention: MessageMention, trigger?: "@" | "/") => {
      const range = rangeForInsertion();
      if (!range) return;
      if (trigger) deleteTriggerBeforeCaret(rootRef.current, range, trigger);
      insertNodeAtRange(createMentionNode(mention), range);
      setMentions([...mentionsRef.current, mention]);
      notifyChange();
    },
    [insertNodeAtRange, notifyChange, rangeForInsertion, rootRef, setMentions],
  );

  useImperativeHandle(
    ref,
    () => ({
      focus: () => contenteditable.focus(),
      restoreDraft: (blocks) => {
        const root = rootRef.current;
        if (!root) return;
        contenteditable.clear();
        setMentions(restoreInlineBlocks(root, blocks));
        deletionRef.current = null;
        lastInputRef.current = null;
        setLightbox(null);
        contenteditable.focus();
        notifyChange();
        mentionTrigger.clear();
      },
      clear: () => {
        contenteditable.clear();
        setLightbox(null);
        mentionsRef.current = [];
        onMentionsChange?.([]);
        onChange("");
        onInlineBlocksChange?.([]);
        mentionTrigger.clear();
      },
      getValue: contenteditable.getValue,
      insertMention: (mention) => insertMentionAtCursor(mention),
      replaceTriggerWithMention: (mention, trigger) =>
        insertMentionAtCursor(mention, trigger),
      clearTrigger: (trigger) => {
        const range = rangeForInsertion();
        if (
          range &&
          deleteTriggerBeforeCaret(rootRef.current, range, trigger)
        ) {
          contenteditable.focus(range);
          notifyChange();
        }
        mentionTrigger.clear();
      },
      removeMention: (mentionId) => {
        findMentionNode(rootRef.current, mentionId)?.remove();
        setMentions(
          mentionsRef.current.filter((mention) => mention.id !== mentionId),
        );
        notifyChange();
      },
      getMentions: () => mentionsRef.current,
      getInlineBlocks,
    }),
    [
      contenteditable,
      getInlineBlocks,
      insertMentionAtCursor,
      mentionTrigger,
      notifyChange,
      rangeForInsertion,
      onChange,
      onInlineBlocksChange,
      onMentionsChange,
      rootRef,
      setMentions,
    ],
  );

  const { handleClick, handleInput, handleKeyDown, showPreview } =
    useRichTextInputEvents({
      breaksBeforeDeletionRef,
      composingRef,
      contenteditable,
      deletionRef,
      externalOnKeyDown,
      lastInputRef,
      mentionTrigger,
      mentionsRef,
      notifyChange,
      preview,
      rootRef,
      setLightbox,
      setMentions,
      setPreview,
    });

  useEffect(() => {
    if (autoFocus) contenteditable.focus();
  }, [autoFocus, contenteditable]);

  return (
    <div className="relative">
      <RichTextEditorContent
        editorRef={rootRef}
        disabled={disabled}
        placeholder={placeholder}
        className={className}
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onKeyUp={() => contenteditable.rememberSelection()}
        onCompositionStart={() => {
          composingRef.current = true;
          mentionTrigger.clear();
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
          contenteditable.rememberSelection();
          notifyChange();
        }}
        onMouseUp={() => {
          contenteditable.rememberSelection();
          mentionTrigger.check();
        }}
        onFocus={() => {
          contenteditable.rememberSelection();
          mentionTrigger.check();
        }}
        onBlur={() => {
          contenteditable.rememberSelection();
          setPreview(null);
        }}
        onMouseOver={showPreview}
        onFocusCapture={showPreview}
        onMouseLeave={() => setPreview(null)}
        onClick={handleClick}
        onPaste={(event) => {
          externalOnPaste?.(event);
          if (event.defaultPrevented) return;
          event.preventDefault();
          document.execCommand(
            "insertText",
            false,
            event.clipboardData.getData("text/plain"),
          );
        }}
      />
      <RichTextImagePreviews
        preview={preview}
        lightbox={lightbox}
        onCloseLightbox={() => setLightbox(null)}
      />
      <style>
        {
          "[contenteditable][data-placeholder]:empty::before { content: attr(data-placeholder); color: var(--muted-foreground); pointer-events: none; position: absolute; }"
        }
      </style>
    </div>
  );
});

RichTextInput.displayName = "RichTextInput";
