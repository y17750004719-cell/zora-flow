"use client";

import type { ProjectTreeItem, WorkflowCanvasContent } from "@zora/shared";

const channelName = "zora:project-tree";
// Separate BroadcastChannel instances in this tab can receive our own posts.
const tabSource = Math.random().toString(36);

export function notifyProjectTreeChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(channelName));
  broadcastProjectTreeChanged();
}

export function broadcastProjectTreeChanged() {
  if (typeof window === "undefined") return;
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(channelName);
    try {
      channel.postMessage(tabSource);
    } finally {
      channel.close();
    }
  }
}

export function subscribeProjectTreeChanges(onChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(channelName, onChange);
  const channel =
    typeof BroadcastChannel === "undefined"
      ? null
      : new BroadcastChannel(channelName);
  channel?.addEventListener("message", (event) => {
    if (event.data !== tabSource) onChange();
  });
  return () => {
    window.removeEventListener(channelName, onChange);
    channel?.close();
  };
}

type DesignItem = Exclude<ProjectTreeItem, { kind: "canvas" }>;
type AttachDocument = (item: DesignItem) => Promise<void>;
const canvasAttachments = new Map<string, AttachDocument>();

export function registerDesignAttachment(
  canvasId: string,
  attach: AttachDocument,
) {
  canvasAttachments.set(canvasId, attach);
  return () => {
    if (canvasAttachments.get(canvasId) === attach)
      canvasAttachments.delete(canvasId);
  };
}

export async function attachDesignDocument(canvasId: string, item: DesignItem) {
  const attach = canvasAttachments.get(canvasId);
  if (!attach) throw new Error("当前画布尚未就绪。");
  await attach(item);
}

type DesignChange = { id: string; title?: string };
const designChannel = "zora:design-document-changed";

export function notifyDesignDocumentChanged(change: DesignChange) {
  window.dispatchEvent(new CustomEvent(designChannel, { detail: change }));
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(designChannel);
    try {
      channel.postMessage({ source: tabSource, change });
    } finally {
      channel.close();
    }
  }
}

export function subscribeDesignDocumentChanges(
  onChange: (change: DesignChange) => void,
) {
  const listener = (event: Event) =>
    onChange((event as CustomEvent<DesignChange>).detail);
  window.addEventListener(designChannel, listener);
  const channel =
    typeof BroadcastChannel === "undefined"
      ? null
      : new BroadcastChannel(designChannel);
  channel?.addEventListener("message", ({ data }) => {
    if (data.source !== tabSource) onChange(data.change);
  });
  return () => {
    window.removeEventListener(designChannel, listener);
    channel?.close();
  };
}

export function applyDesignDocumentChanges(
  content: WorkflowCanvasContent,
  changes: ReadonlyMap<string, string | undefined> | undefined,
): WorkflowCanvasContent {
  if (!changes?.size) return content;
  const removed = new Set<string>();
  const nodes = content.nodes.flatMap((node) => {
    const id = node.data.designDocumentId;
    if (!id || !changes.has(id)) return [node];
    const title = changes.get(id);
    if (title !== undefined)
      return [{ ...node, data: { ...node.data, label: title } }];
    removed.add(node.id);
    return [];
  });
  return {
    ...content,
    nodes,
    edges: content.edges.filter(
      (edge) => !removed.has(edge.source) && !removed.has(edge.target),
    ),
  };
}
