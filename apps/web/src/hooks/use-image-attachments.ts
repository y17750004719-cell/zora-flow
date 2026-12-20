"use client";

import type { DraftMessage } from "@zora/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { uploadFile } from "../lib/server-api";

export type ImageAttachmentState = {
  id: string;
  file?: File;
  preview: string;
  uploading: boolean;
  error?: string;
  assetId?: string;
  url?: string;
  mimeType: string;
  source: "upload" | "canvas-ref";
  name?: string;
};

export type CanvasImageRef = {
  assetId: string;
  url: string;
  preview?: string;
  mimeType: string;
  name?: string;
};

/** A fully-uploaded attachment ready to be sent, including its origin source. */
export type ReadyAttachment = DraftMessage["attachments"][number];

export function getReadyAttachments(
  attachments: readonly ImageAttachmentState[],
) {
  return attachments.flatMap(
    ({
      assetId,
      url,
      mimeType,
      source,
      name,
      uploading,
      error,
    }): ReadyAttachment[] =>
      assetId && url && !uploading && !error
        ? [{ assetId, url, mimeType, source, ...(name ? { name } : {}) }]
        : [],
  );
}

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
const ALLOWED_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export function useImageAttachments(accessToken: string, projectId?: string) {
  const [attachments, setAttachments] = useState<ImageAttachmentState[]>([]);
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;

  // Use a ref mirror of attachments for retryUpload to avoid stale closures.
  // Without this, retryUpload would capture a snapshot of `attachments` at
  // the time it was called, potentially missing concurrent state updates.
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  // Clean up all object URLs on unmount to prevent memory leaks
  useEffect(() => {
    return () => {
      for (const att of attachmentsRef.current) {
        if (att.preview && att.source === "upload") {
          URL.revokeObjectURL(att.preview);
        }
      }
    };
  }, []);

  const addFiles = useCallback(
    (files: File[]) => {
      const newAttachments: ImageAttachmentState[] = [];

      for (const file of files) {
        if (!ALLOWED_TYPES.has(file.type)) {
          console.warn("[image-attachments] Rejected file type:", file.type);
          continue;
        }
        if (file.size > MAX_FILE_SIZE_BYTES) {
          const id = crypto.randomUUID();
          newAttachments.push({
            id,
            name: file.name,
            preview: "",
            uploading: false,
            error: "File exceeds 10MB limit",
            mimeType: file.type,
            source: "upload",
          });
          continue;
        }

        const id = crypto.randomUUID();
        const preview = URL.createObjectURL(file);
        newAttachments.push({
          id,
          file,
          preview,
          uploading: true,
          mimeType: file.type,
          source: "upload",
          name: file.name,
        });

        // Start upload
        uploadFile(accessTokenRef.current, file, projectId)
          .then((res) => {
            setAttachments((prev) =>
              prev.map((a) =>
                a.id === id
                  ? {
                      ...a,
                      uploading: false,
                      assetId: res.asset.id,
                      url: res.url,
                    }
                  : a,
              ),
            );
          })
          .catch((err) => {
            console.warn("[image-attachments] Upload failed:", err);
            setAttachments((prev) =>
              prev.map((a) =>
                a.id === id
                  ? {
                      ...a,
                      uploading: false,
                      error:
                        err instanceof Error ? err.message : "Upload failed",
                    }
                  : a,
              ),
            );
          });
      }

      if (newAttachments.length > 0) {
        attachmentsRef.current = [...attachmentsRef.current, ...newAttachments];
        setAttachments((prev) => [...prev, ...newAttachments]);
      }
      return newAttachments;
    },
    [projectId],
  );

  const addCanvasRef = useCallback((ref: CanvasImageRef) => {
    const existing = attachmentsRef.current.find(
      (attachment) =>
        attachment.source === "canvas-ref" &&
        attachment.assetId === ref.assetId,
    );
    const preview = ref.preview ?? ref.url;
    if (
      existing &&
      existing.preview === preview &&
      existing.url === ref.url &&
      existing.mimeType === ref.mimeType &&
      existing.name === (ref.name || undefined)
    ) {
      return existing.id;
    }
    const id = existing?.id ?? crypto.randomUUID();
    const attachment: ImageAttachmentState = {
      id,
      preview,
      uploading: false,
      assetId: ref.assetId,
      url: ref.url,
      mimeType: ref.mimeType,
      source: "canvas-ref",
      ...(ref.name ? { name: ref.name } : {}),
    };
    const update = (prev: ImageAttachmentState[]) =>
      existing
        ? prev.map((item) => (item.id === id ? attachment : item))
        : [...prev, attachment];
    // Reserve the ID immediately so repeated additions in one event share it.
    attachmentsRef.current = update(attachmentsRef.current);
    setAttachments(update);
    return id;
  }, []);

  const retryUpload = useCallback(
    (id: string) => {
      // Read from ref to get the latest attachments state, avoiding stale closure
      const att = attachmentsRef.current.find((a) => a.id === id);
      if (!att?.file || att.uploading) return;

      setAttachments((prev) =>
        prev.map((a) =>
          a.id === id
            ? (() => {
                const { error: _error, ...rest } = a;
                return { ...rest, uploading: true };
              })()
            : a,
        ),
      );

      uploadFile(accessTokenRef.current, att.file, projectId)
        .then((res) => {
          setAttachments((prev) =>
            prev.map((a) =>
              a.id === id
                ? {
                    ...a,
                    uploading: false,
                    assetId: res.asset.id,
                    url: res.url,
                  }
                : a,
            ),
          );
        })
        .catch((err) => {
          console.warn("[image-attachments] Retry upload failed:", err);
          setAttachments((prev) =>
            prev.map((a) =>
              a.id === id
                ? {
                    ...a,
                    uploading: false,
                    error: err instanceof Error ? err.message : "Upload failed",
                  }
                : a,
            ),
          );
        });
    },
    [projectId],
  );

  const removeAttachment = useCallback((id: string) => {
    const attachment = attachmentsRef.current.find((item) => item.id === id);
    if (attachment?.preview && attachment.source === "upload")
      URL.revokeObjectURL(attachment.preview);
    attachmentsRef.current = attachmentsRef.current.filter(
      (attachment) => attachment.id !== id,
    );
    setAttachments((prev) => prev.filter((attachment) => attachment.id !== id));
  }, []);

  const clearAll = useCallback(() => {
    for (const attachment of attachmentsRef.current) {
      if (attachment.preview && attachment.source === "upload")
        URL.revokeObjectURL(attachment.preview);
    }
    attachmentsRef.current = [];
    setAttachments([]);
  }, []);

  const reorderAttachments = useCallback((from: number, to: number) => {
    const items = [...attachmentsRef.current];
    const moved = items[from];
    if (!moved || !items[to] || from === to) return;
    items.splice(from, 1);
    items.splice(to, 0, moved);
    attachmentsRef.current = items;
    setAttachments((current) => {
      const byId = new Map(current.map((item) => [item.id, item]));
      return items.flatMap(({ id }) => {
        const item = byId.get(id);
        return item ? [item] : [];
      });
    });
  }, []);

  const restoreAttachments = useCallback(
    (items: readonly ReadyAttachment[]) => {
      clearAll();
      const restored = items.map((item) => ({
        assetId: item.assetId,
        url: item.url,
        mimeType: item.mimeType,
        source: item.source,
        ...(item.name ? { name: item.name } : {}),
        id: crypto.randomUUID(),
        preview: item.url,
        uploading: false,
      }));
      attachmentsRef.current = restored;
      setAttachments(restored);
    },
    [clearAll],
  );

  const isUploading = attachments.some((a) => a.uploading);
  const readyAttachments = getReadyAttachments(attachments);

  return {
    attachments,
    addFiles,
    addCanvasRef,
    retryUpload,
    removeAttachment,
    clearAll,
    reorderAttachments,
    restoreAttachments,
    isUploading,
    readyAttachments,
  };
}
