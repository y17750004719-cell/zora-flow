"use client";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import type { WorkflowNode } from "@/components/workflow/types";
import { getWorkflowImageItems } from "@/components/workflow/utils/canvas-images";
import { type BotAnchor, botApi } from "@/lib/bot-api";
import type { CanvasImageItem } from "@/lib/canvas-transform";
import { getServerBaseUrl } from "@/lib/env";
import { fetchWorkflowCanvas } from "@/lib/server-api";
import { useEffect, useState } from "react";

export function BotVisualAnchorsPanel({
  token,
  canvasId,
  anchors,
  refresh,
  report,
  images: suppliedImages,
  onFocusCanvasNode,
}: {
  token: string;
  canvasId: string;
  anchors: BotAnchor[];
  refresh: () => Promise<void>;
  report: (error: unknown) => void;
  images?: CanvasImageItem[] | undefined;
  onFocusCanvasNode?: ((id: string) => void) | undefined;
}) {
  const [images, setImages] = useState<CanvasImageItem[]>([]);
  const [chosen, setChosen] = useState<CanvasImageItem | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [roleNote, setRoleNote] = useState("");
  const { confirm, dialog } = useConfirmDialog();
  useEffect(() => {
    if (suppliedImages) return;
    let active = true;
    setImages([]);
    void fetchWorkflowCanvas(token, canvasId)
      .then(({ canvas }) => {
        if (active)
          setImages(
            getWorkflowImageItems(canvas.content.nodes as WorkflowNode[]),
          );
      })
      .catch(report);
    return () => {
      active = false;
    };
  }, [token, canvasId, report, suppliedImages]);
  async function save() {
    try {
      if (editing)
        await botApi.editAnchor(token, canvasId, editing, { label, roleNote });
      else if (chosen)
        await botApi.addAnchor(token, canvasId, {
          assetRef: `asset:${chosen.assetId}`,
          nodeId: chosen.nodeId,
          label,
          roleNote,
        });
      setChosen(null);
      setEditing(null);
      setLabel("");
      setRoleNote("");
      await refresh();
    } catch (error) {
      report(error);
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm">已钉选 {anchors.length} / 8</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {anchors.map((anchor) => (
          <div
            key={anchor.id}
            className="rounded-lg border border-border p-3 text-sm"
          >
            {anchor.previewUrl && (
              <img
                src={`${getServerBaseUrl()}${anchor.previewUrl}`}
                alt=""
                className="mb-2 h-24 w-full rounded object-cover"
              />
            )}
            <strong>{anchor.label}</strong>
            <p>{anchor.roleNote}</p>
            {!anchor.exists && <p>资产已移除</p>}
            {anchor.exists && !anchor.nodeAlive && <p>画布节点已移除</p>}
            <div className="mt-2 flex gap-3">
              {anchor.nodeAlive && anchor.nodeId && onFocusCanvasNode && (
                <button
                  type="button"
                  onClick={() => onFocusCanvasNode(anchor.nodeId as string)}
                >
                  定位到画布
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setChosen(null);
                  setEditing(anchor.id);
                  setLabel(anchor.label);
                  setRoleNote(anchor.roleNote);
                }}
              >
                编辑
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (
                    !(await confirm({
                      neutral: true,
                      title: "移除视觉锚点？",
                      description: anchor.label,
                      confirmLabel: "移除",
                    }))
                  )
                    return;
                  try {
                    await botApi.deleteAnchor(token, canvasId, anchor.id);
                    await refresh();
                  } catch (error) {
                    report(error);
                  }
                }}
              >
                移除
              </button>
            </div>
          </div>
        ))}
      </div>
      <p className="text-sm font-medium">从当前项目画布钉选</p>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {(suppliedImages ?? images).map((image) => (
          <button
            type="button"
            key={image.id}
            className="overflow-hidden rounded-lg border border-border p-1 text-left text-xs"
            onClick={() => {
              setEditing(null);
              setChosen(image);
              setLabel(image.name || "视觉锚点");
              setRoleNote("");
            }}
          >
            <img
              src={image.thumbnailUrl}
              alt=""
              className="h-20 w-full object-cover"
            />
            {image.name}
          </button>
        ))}
      </div>
      {(chosen || editing) && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <label className="block text-sm">
            标签
            <input
              maxLength={60}
              className="ml-2 rounded border border-border bg-background p-2"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          <label className="block text-sm">
            角色说明
            <textarea
              maxLength={240}
              className="mt-1 block w-full rounded border border-border bg-background p-2"
              value={roleNote}
              onChange={(e) => setRoleNote(e.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={!label.trim()}
            className="rounded-lg bg-foreground px-3 py-2 text-background disabled:opacity-50"
            onClick={() => void save()}
          >
            保存
          </button>{" "}
          <button
            type="button"
            onClick={() => {
              setChosen(null);
              setEditing(null);
            }}
          >
            取消
          </button>
        </div>
      )}
      {dialog}
    </div>
  );
}
