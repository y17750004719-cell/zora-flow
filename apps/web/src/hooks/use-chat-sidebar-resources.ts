import { useCallback, useEffect, useRef, useState } from "react";

import type { MessageMention } from "@zora/shared";
import type {
  CanvasImageItem,
  MessageMentionPickerItem,
  SkillMentionItem,
} from "../components/canvas-image-picker";
import type { ChatInputHandle } from "../components/chat-input";
import type { SkillCommandItem } from "../components/skill-command-picker";
import type { CanvasSelectedElement } from "../lib/canvas-transform";
import { fetchWorkspaceSkills } from "../lib/server-api";
import {
  type ReadyAttachment,
  useImageAttachments,
} from "./use-image-attachments";

export function useChatSidebarResources({
  accessToken,
  onRequestCanvasImages,
  selectedCanvasElements,
  selectedCanvasImageIds,
  chatInputRef,
}: {
  accessToken: string;
  onRequestCanvasImages?: (() => CanvasImageItem[]) | undefined;
  selectedCanvasImageIds?: string[] | undefined;
  selectedCanvasElements?: CanvasSelectedElement[] | undefined;
  chatInputRef: React.RefObject<ChatInputHandle | null>;
}) {
  const [atQuery, setAtQuery] = useState<string | null>(null);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [highlightedAttachment, setHighlightedAttachment] = useState<{
    id: string;
    revision: number;
  }>();
  const [skillMentionItems, setSkillMentionItems] = useState<
    SkillMentionItem[]
  >([]);
  const canvasSelectionRef = useRef(new Set<string>());
  const automaticCanvasRefsRef = useRef(new Map<string, string>());
  const suppressedCanvasRefsRef = useRef(new Set<string>());
  const {
    attachments,
    addFiles,
    addCanvasRef,
    retryUpload,
    removeAttachment,
    clearAll,
    isUploading,
    readyAttachments,
    reorderAttachments,
    restoreAttachments,
  } = useImageAttachments(accessToken);
  const canvasImageItems = onRequestCanvasImages?.() ?? [];

  useEffect(() => {
    const selectedIds = new Set(
      selectedCanvasImageIds ??
        (selectedCanvasElements ?? [])
          .filter((element) => element.type === "image" && element.fileId)
          .map((element) => element.id),
    );
    for (const assetId of canvasSelectionRef.current) {
      if (selectedIds.has(assetId)) continue;
      suppressedCanvasRefsRef.current.delete(assetId);
      const attachmentId = automaticCanvasRefsRef.current.get(assetId);
      if (attachmentId) removeAttachment(attachmentId);
      automaticCanvasRefsRef.current.delete(assetId);
    }
    canvasSelectionRef.current = selectedIds;
    for (const [assetId, attachmentId] of automaticCanvasRefsRef.current) {
      if (
        selectedIds.has(assetId) &&
        !attachments.some((attachment) => attachment.id === attachmentId)
      ) {
        suppressedCanvasRefsRef.current.add(assetId);
        automaticCanvasRefsRef.current.delete(assetId);
      }
    }
    for (const item of canvasImageItems) {
      if (
        !selectedIds.has(item.assetId) ||
        suppressedCanvasRefsRef.current.has(item.assetId)
      )
        continue;
      const existing = attachments.find(
        (attachment) =>
          attachment.source === "canvas-ref" &&
          attachment.assetId === item.assetId,
      );
      const id = addCanvasRef({
        assetId: item.assetId,
        url: item.url,
        preview: item.thumbnailUrl,
        mimeType: item.mimeType,
        name: item.name,
      });
      if (!existing) automaticCanvasRefsRef.current.set(item.assetId, id);
    }
  }, [
    addCanvasRef,
    attachments,
    canvasImageItems,
    removeAttachment,
    selectedCanvasElements,
    selectedCanvasImageIds,
  ]);

  const handleRemoveAttachment = useCallback(
    (id: string) => {
      const attachment = attachments.find((item) => item.id === id);
      if (attachment?.source === "canvas-ref" && attachment.assetId) {
        automaticCanvasRefsRef.current.delete(attachment.assetId);
        if (canvasSelectionRef.current.has(attachment.assetId))
          suppressedCanvasRefsRef.current.add(attachment.assetId);
      }
      removeAttachment(id);
    },
    [attachments, removeAttachment],
  );

  const clearComposerAttachments = useCallback(() => {
    for (const assetId of canvasSelectionRef.current)
      suppressedCanvasRefsRef.current.add(assetId);
    automaticCanvasRefsRef.current.clear();
    clearAll();
  }, [clearAll]);

  const restoreComposerAttachments = useCallback(
    (items: ReadyAttachment[]) => {
      for (const assetId of canvasSelectionRef.current)
        suppressedCanvasRefsRef.current.add(assetId);
      for (const item of items) {
        if (item.source === "canvas-ref")
          suppressedCanvasRefsRef.current.delete(item.assetId);
      }
      automaticCanvasRefsRef.current.clear();
      restoreAttachments(items);
    },
    [restoreAttachments],
  );

  useEffect(() => {
    if (!accessToken) return;
    let cancelled = false;
    fetchWorkspaceSkills(accessToken)
      .then((data) => {
        if (cancelled) return;
        setSkillMentionItems(
          (data.skills ?? [])
            .filter((skill) => skill.enabled)
            .map((skill) => ({
              kind: "skill" as const,
              id: skill.id,
              label: skill.name,
              slug: skill.slug,
              description: skill.description,
            })),
        );
      })
      .catch(() => {
        if (!cancelled) setSkillMentionItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [accessToken]);

  const handleMentionSelect = useCallback(
    (item: MessageMentionPickerItem) => {
      if (item.kind === "canvas-image") {
        automaticCanvasRefsRef.current.delete(item.assetId);
        suppressedCanvasRefsRef.current.delete(item.assetId);
        const id = addCanvasRef({
          assetId: item.assetId,
          url: item.url,
          preview: item.thumbnailUrl,
          mimeType: item.mimeType,
          name: item.name,
        });
        chatInputRef.current?.clearTrigger("@");
        setHighlightedAttachment((previous) => ({
          id,
          revision: (previous?.revision ?? 0) + 1,
        }));
      } else if (item.kind === "brand-kit-asset") {
        const { kind: _kind, ...asset } = item;
        chatInputRef.current?.replaceTriggerWithMention(
          { ...asset, mentionType: "brand-kit-asset" },
          "@",
        );
      }
      setAtQuery(null);
    },
    [addCanvasRef, chatInputRef],
  );

  const handleSkillSelect = useCallback(
    (skill: SkillCommandItem) => {
      chatInputRef.current?.replaceTriggerWithMention(
        {
          mentionType: "skill",
          id: skill.id,
          label: skill.label,
          slug: skill.slug,
        },
        "/",
      );
      setSlashQuery(null);
    },
    [chatInputRef],
  );

  const mentionItems: MessageMentionPickerItem[] = canvasImageItems;
  const skillItems: SkillCommandItem[] = skillMentionItems.map((item) => ({
    id: item.id,
    label: item.label,
    slug: item.slug,
    description: item.description || "",
    category: "Custom",
  }));

  return {
    attachments,
    addFiles,
    addCanvasRef,
    retryUpload,
    removeAttachment,
    clearAll,
    isUploading,
    readyAttachments,
    reorderAttachments,
    restoreComposerAttachments,
    highlightedAttachment,
    atQuery,
    setAtQuery,
    slashQuery,
    setSlashQuery,
    canvasImageItems,
    mentionItems,
    skillItems,
    handleRemoveAttachment,
    clearComposerAttachments,
    handleMentionSelect,
    handleSkillSelect,
  };
}
