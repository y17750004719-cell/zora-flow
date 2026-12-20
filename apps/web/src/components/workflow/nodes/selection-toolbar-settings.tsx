"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import { saveGlobalImageAction } from "@/lib/save-image-action";
import type { ImageModelInfo } from "@/lib/server-api";
import type { WorkflowActionSource, WorkflowActions } from "@zora/shared";
import { GripVertical, Pin, PinOff, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { WorkflowCanvasContextValue } from "../types";
import type { ImageAction } from "../utils/image-action";
import {
  type SelectionTool,
  type SelectionToolPreference,
  allSelectionTools,
  defaultSelectionTools,
  moveSelectionTool,
  selectionTools,
} from "../utils/selection-tools";
import { ImageActionSettings } from "./image-action-settings";
const transferType = "application/x-zora-selection-tool";

export function SelectionToolbarSettings({
  open,
  trigger,
  preference,
  setPreference,
  onClose,
  openImageTools,
  token,
  imageModels,
  globalActions,
  refreshImageActions,
  entry = "layout",
}: {
  open: boolean;
  trigger: HTMLElement;
  preference: SelectionToolPreference;
  setPreference: (preference: SelectionToolPreference) => void;
  onClose: () => void;
  openImageTools: (action: ImageAction) => void;
  token: string;
  imageModels: ImageModelInfo[];
  globalActions?: WorkflowActions | undefined;
  refreshImageActions?: WorkflowCanvasContextValue["refreshImageActions"];
  entry?: "layout" | ImageAction;
}) {
  const [tab, setTab] = useState<"layout" | "sources">(
    entry === "layout" ? "layout" : "sources",
  );
  const [action, setAction] = useState<ImageAction>(
    entry === "layout" ? "cutout" : entry,
  );
  useEffect(() => {
    if (!open) return;
    setTab(entry === "layout" ? "layout" : "sources");
    if (entry !== "layout") setAction(entry);
  }, [entry, open]);
  useEffect(() => {
    if (open && tab === "sources") void refreshImageActions?.();
  }, [open, tab, refreshImageActions]);
  const saveSource = async (source: WorkflowActionSource | undefined) => {
    await saveGlobalImageAction(token, action, source);
    if (typeof BroadcastChannel === "undefined") await refreshImageActions?.();
  };
  return (
    <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[85dvh] overflow-y-auto motion-reduce:animate-none sm:max-w-xl"
        finalFocus={() => (trigger.isConnected ? trigger : true)}
      >
        <DialogHeader>
          <DialogTitle>自定义工具栏</DialogTitle>
          <DialogDescription>
            固定或排列常用工具，或配置全局图片工具来源。
          </DialogDescription>
        </DialogHeader>
        <SegmentedPlatePicker
          aria-label="工具栏设置"
          options={[
            { value: "layout", label: "工具排列" },
            { value: "sources", label: "工具来源" },
          ]}
          value={tab}
          onChange={setTab}
          size="sm"
        />
        {tab === "layout" ? (
          <ToolArrangement
            preference={preference}
            setPreference={setPreference}
          />
        ) : (
          <div className="grid gap-4">
            <p className="text-sm text-muted-foreground">
              配置图片工具来源（全局作用于所有画布）
            </p>
            <div
              className="flex flex-wrap gap-1"
              role="tablist"
              aria-label="图片工具"
            >
              {(
                [
                  ["cutout", "抠图"],
                  ["erase", "擦除"],
                  ["repaint", "局部重绘"],
                  ["expand", "扩图"],
                  ["upscale", "高清"],
                  ["decompose", "拆图层"],
                ] as const
              ).map(([id, label]) => (
                <Button
                  key={id}
                  type="button"
                  size="sm"
                  variant={action === id ? "secondary" : "ghost"}
                  aria-pressed={action === id}
                  onClick={() => setAction(id)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <ImageActionSettings
              key={action}
              action={action}
              token={token}
              saved={globalActions?.[action]}
              imageModels={imageModels}
              onSave={saveSource}
            />
            <Button variant="ghost" onClick={() => openImageTools(action)}>
              前往设置页
            </Button>
            <div className="flex justify-end border-t border-border pt-4">
              <DialogClose render={<Button type="button" size="sm" />}>
                完成
              </DialogClose>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ToolArrangement({
  preference,
  setPreference,
}: {
  preference: SelectionToolPreference;
  setPreference: (preference: SelectionToolPreference) => void;
}) {
  const { pinned, showNames } = preference;
  const more = allSelectionTools.filter((id) => !pinned.includes(id));
  const focusPin = useRef<SelectionTool>(undefined);
  const pinButtons = useRef<Partial<Record<SelectionTool, HTMLButtonElement>>>(
    {},
  );
  const move = (id: SelectionTool, index: number) => {
    const next = moveSelectionTool(pinned, id, index);
    if (next !== pinned) setPreference({ ...preference, pinned: next });
  };
  const row = (id: SelectionTool, index?: number) => {
    const { label, icon: Icon } = selectionTools[id];
    const isPinned = index !== undefined;
    const pinLabel = `${isPinned ? "取消固定" : "固定"}${label}`;
    const PinIcon = isPinned ? PinOff : Pin;
    return (
      <li
        key={id}
        className="flex items-center gap-2 rounded-lg border border-border px-2 py-1"
        onDragOver={
          isPinned
            ? (event) => {
                if (!event.dataTransfer.types.includes(transferType)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
              }
            : undefined
        }
        onDrop={
          isPinned
            ? (event) => {
                event.preventDefault();
                const id = pinned.find(
                  (item) => item === event.dataTransfer.getData(transferType),
                );
                if (id) move(id, index);
              }
            : undefined
        }
      >
        {isPinned && (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="cursor-grab active:cursor-grabbing"
            aria-label={`调整${label}顺序`}
            title="拖动或按上、下方向键排序"
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData(transferType, id);
              event.dataTransfer.effectAllowed = "move";
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              event.stopPropagation();
              move(id, index + (event.key === "ArrowUp" ? -1 : 1));
            }}
          >
            <GripVertical aria-hidden="true" />
          </Button>
        )}
        <Icon
          size={16}
          aria-hidden="true"
          className="shrink-0 text-muted-foreground"
        />
        <span className="flex-1">{label}</span>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          ref={(element) => {
            if (!element) return;
            pinButtons.current[id] = element;
          }}
          aria-label={pinLabel}
          title={pinLabel}
          onClick={() => {
            focusPin.current = id;
            setPreference({
              ...preference,
              pinned: isPinned
                ? pinned.filter((item) => item !== id)
                : [...pinned, id],
            });
          }}
        >
          <PinIcon aria-hidden="true" />
        </Button>
      </li>
    );
  };
  useEffect(() => {
    if (!focusPin.current) return;
    pinButtons.current[focusPin.current]?.focus();
    focusPin.current = undefined;
  });
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="min-w-0">
          <div className="mb-2 flex h-8 items-center justify-between gap-1">
            <h3 className="font-medium">已固定</h3>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setPreference(defaultSelectionTools)}
            >
              <RotateCcw aria-hidden="true" />
              恢复默认
            </Button>
          </div>
          {pinned.length ? (
            <ol aria-label="已固定" className="grid gap-2">
              {pinned.map(row)}
            </ol>
          ) : (
            <p className="text-muted-foreground">暂无固定工具</p>
          )}
        </div>
        <div className="min-w-0">
          <h3 className="mb-2 flex h-8 items-center font-medium">更多工具</h3>
          {more.length ? (
            <ul aria-label="更多工具" className="grid gap-2">
              {more.map((id) => row(id))}
            </ul>
          ) : (
            <p className="text-muted-foreground">所有工具均已固定</p>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-border pt-4">
        <label className="flex items-center gap-2">
          <input
            className="size-4 accent-primary"
            type="checkbox"
            checked={showNames}
            onChange={(event) =>
              setPreference({
                ...preference,
                showNames: event.currentTarget.checked,
              })
            }
          />
          显示工具名称
        </label>
        <DialogClose render={<Button type="button" size="sm" />}>
          完成
        </DialogClose>
      </div>
    </>
  );
}
