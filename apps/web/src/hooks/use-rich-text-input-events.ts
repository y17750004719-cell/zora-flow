import { useCallback, useEffect } from "react";

import type { MessageMention } from "@zora/shared";
import {
  type DeletionSnapshot,
  INLINE_NODE_SELECTOR,
  extractMentionFromNode,
  isRangeAtEnd,
  previousAtomicSibling,
  removeDeletionPlaceholder,
  snapshotDeletion,
  trailingAtomicSibling,
} from "../components/rich-text-dom";
import type {
  RichTextHoverPreview,
  RichTextLightboxState,
} from "../components/rich-text-image-previews";
import type { UseContenteditableReturn } from "./use-contenteditable";
import type { UseMentionTriggerReturn } from "./use-mention-trigger";

export function useRichTextInputEvents({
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
}: {
  breaksBeforeDeletionRef: React.MutableRefObject<Set<Element> | null>;
  composingRef: React.MutableRefObject<boolean>;
  contenteditable: UseContenteditableReturn;
  deletionRef: React.MutableRefObject<DeletionSnapshot | null>;
  externalOnKeyDown?:
    | ((event: React.KeyboardEvent<HTMLDivElement>) => void)
    | undefined;
  lastInputRef: React.MutableRefObject<DeletionSnapshot | null>;
  mentionTrigger: UseMentionTriggerReturn;
  mentionsRef: React.MutableRefObject<MessageMention[]>;
  notifyChange: () => void;
  preview: RichTextHoverPreview | null;
  rootRef: React.RefObject<HTMLDivElement | null>;
  setLightbox: (value: RichTextLightboxState | null) => void;
  setMentions: (value: MessageMention[]) => void;
  setPreview: (value: RichTextHoverPreview | null) => void;
}) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const beforeInput = (event: InputEvent) => {
      if (composingRef.current || event.isComposing) return;
      const deletion = event.inputType.startsWith("delete");
      const history =
        event.inputType === "historyUndo" || event.inputType === "historyRedo";
      deletionRef.current = deletion || history ? snapshotDeletion(root) : null;
      breaksBeforeDeletionRef.current = deletion
        ? new Set(root.querySelectorAll("br"))
        : null;
    };
    root.addEventListener("beforeinput", beforeInput);
    return () => root.removeEventListener("beforeinput", beforeInput);
  }, [rootRef, composingRef, deletionRef, breaksBeforeDeletionRef]);

  useEffect(() => {
    const remember = () => {
      if (rootRef.current?.contains(document.activeElement))
        contenteditable.rememberSelection();
    };
    document.addEventListener("selectionchange", remember);
    return () => document.removeEventListener("selectionchange", remember);
  }, [contenteditable, rootRef]);

  const handleInput = useCallback(
    (event: React.FormEvent<HTMLDivElement>) => {
      if (!composingRef.current) {
        const inputType = (event.nativeEvent as InputEvent).inputType;
        const before =
          deletionRef.current ??
          (inputType === "historyUndo" || inputType === "historyRedo"
            ? lastInputRef.current
            : null);
        removeDeletionPlaceholder(rootRef.current, before);
        const onlyChild =
          rootRef.current?.childNodes.length === 1
            ? rootRef.current.firstChild
            : null;
        if (
          onlyChild instanceof HTMLBRElement &&
          breaksBeforeDeletionRef.current &&
          !breaksBeforeDeletionRef.current.has(onlyChild)
        )
          onlyChild.remove();
        deletionRef.current = null;
        breaksBeforeDeletionRef.current = null;
        lastInputRef.current = rootRef.current
          ? snapshotDeletion(rootRef.current)
          : null;
      }
      const root = rootRef.current;
      if (root) {
        const nodes = Array.from(
          root.querySelectorAll<HTMLElement>('[data-inline-node="mention"]'),
        );
        const next = nodes
          .map((node) => extractMentionFromNode(node))
          .filter((mention): mention is MessageMention => mention !== null);
        const changed =
          next.length !== mentionsRef.current.length ||
          !next.every(
            (mention, index) =>
              mention.id === mentionsRef.current[index]?.id &&
              mention.mentionType === mentionsRef.current[index]?.mentionType,
          );
        if (changed) setMentions(next);
      }
      contenteditable.rememberSelection();
      notifyChange();
    },
    [
      breaksBeforeDeletionRef,
      composingRef,
      contenteditable,
      deletionRef,
      lastInputRef,
      mentionsRef,
      notifyChange,
      rootRef,
      setMentions,
    ],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      setPreview(null);
      if (composingRef.current || event.nativeEvent.isComposing) return;
      if (event.key === "Escape") {
        mentionTrigger.clear();
        return;
      }
      if (event.key === "Backspace") {
        const focused = (event.target as HTMLElement).closest<HTMLElement>(
          INLINE_NODE_SELECTOR,
        );
        const range = contenteditable.getSelectionRange();
        const previous =
          focused ??
          (range?.collapsed
            ? (previousAtomicSibling(range) ??
              (isRangeAtEnd(range, rootRef.current)
                ? trailingAtomicSibling(rootRef.current)
                : null))
            : null);
        if (previous) {
          event.preventDefault();
          const mentionId = previous.dataset.mentionId;
          previous.remove();
          if (mentionId)
            setMentions(
              mentionsRef.current.filter((mention) => mention.id !== mentionId),
            );
          notifyChange();
          return;
        }
      }
      contenteditable.rememberSelection();
      externalOnKeyDown?.(event);
    },
    [
      composingRef,
      contenteditable,
      externalOnKeyDown,
      mentionTrigger,
      mentionsRef,
      notifyChange,
      rootRef,
      setMentions,
      setPreview,
    ],
  );

  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const image = (event.target as HTMLElement).closest<HTMLElement>(
        "[data-inline-preview-src]",
      );
      if (!image?.dataset.inlinePreviewSrc) return;
      event.preventDefault();
      setPreview(null);
      setLightbox({
        src: image.dataset.inlinePreviewSrc,
        label: image.dataset.inlinePreviewLabel ?? "Image",
      });
    },
    [setLightbox, setPreview],
  );

  const showPreview = useCallback(
    (
      event:
        | React.MouseEvent<HTMLDivElement>
        | React.FocusEvent<HTMLDivElement>,
    ) => {
      const target = (event.target as HTMLElement).closest<HTMLElement>(
        "[data-inline-preview-src]",
      );
      if (!target) return;
      const rect = target.getBoundingClientRect();
      const above = rect.top >= window.innerHeight - rect.bottom;
      setPreview({
        src: target.dataset.inlinePreviewSrc ?? "",
        label: target.dataset.inlinePreviewLabel ?? "Image",
        x: rect.left + rect.width / 2,
        y: above ? rect.top - 8 : rect.bottom + 8,
        above,
      });
    },
    [setPreview],
  );

  useEffect(() => {
    if (!preview) return;
    const close = () => setPreview(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [preview, setPreview]);

  return { handleClick, handleInput, handleKeyDown, showPreview };
}
