import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { assetPreviewUrl } from "@/lib/local-media-url";
import type { LayerFrameItem } from "@zora/shared";
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  Trash2,
} from "lucide-react";
import { useRef, useState } from "react";

export function LayerFramePanel({
  layers,
  selected,
  onSelect,
  onChange,
  left,
  top,
}: {
  layers: LayerFrameItem[];
  selected: string | undefined;
  onSelect: (id: string) => void;
  onChange: (layers: LayerFrameItem[]) => void;
  left: number;
  top: number;
}) {
  const { confirm, dialog } = useConfirmDialog();
  const dragging = useRef<string>(undefined);
  const [over, setOver] = useState<string>();
  const ordered = [...layers].sort((a, b) => b.zIndex - a.zIndex);
  const patch = (id: string, change: Partial<LayerFrameItem>) =>
    onChange(
      layers.map((layer) =>
        layer.id === id ? { ...layer, ...change } : layer,
      ),
    );
  function move(id: string, to: number) {
    const from = ordered.findIndex((layer) => layer.id === id);
    if (from < 0 || from === to || to < 0 || to >= ordered.length) return;
    const next = ordered.slice();
    const [layer] = next.splice(from, 1);
    if (!layer) return;
    next.splice(to, 0, layer);
    onChange(
      next.map((item, index) => ({ ...item, zIndex: next.length - index - 1 })),
    );
  }

  const button = "rounded p-1 hover:bg-muted disabled:opacity-30";
  return (
    <aside
      aria-label="图层列表"
      className="nodrag nopan nowheel nokey pointer-events-auto absolute z-20 max-h-[360px] w-64 overflow-auto rounded-xl border border-border bg-card/95 p-2 text-xs shadow-float"
      style={{ left, top }}
    >
      <div className="px-2 py-1 font-medium">图层</div>
      {!ordered.length && (
        <p className="p-2 text-muted-foreground">暂无图层，可从画布拖入图片</p>
      )}
      {ordered.map((layer, index) => {
        const Visibility = layer.visible ? Eye : EyeOff;
        const LockIcon = layer.locked ? Lock : LockOpen;
        return (
          <div
            key={layer.id}
            className={`flex items-center gap-0.5 rounded border-t px-1 py-1 ${over === layer.id ? "border-primary" : "border-transparent"} ${selected === layer.id ? "bg-muted" : ""} ${layer.visible ? "" : "opacity-60"}`}
            draggable
            onDragStart={(event) => {
              dragging.current = layer.id;
              event.dataTransfer.setData("text/plain", layer.id);
            }}
            onDragEnd={() => {
              dragging.current = undefined;
              setOver(undefined);
            }}
            onDragOver={(event) => {
              if (dragging.current) {
                event.preventDefault();
                setOver(layer.id);
              }
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (dragging.current) move(dragging.current, index);
              dragging.current = undefined;
              setOver(undefined);
            }}
          >
            <button
              type="button"
              className="shrink-0 rounded hover:ring-1 hover:ring-primary"
              aria-label={`选中 ${layer.name}`}
              onClick={() => onSelect(layer.id)}
            >
              <img
                alt=""
                className="size-7 rounded bg-muted object-contain"
                src={assetPreviewUrl(layer.assetId, 256)}
              />
            </button>
            <input
              aria-label={`重命名 ${layer.name}`}
              key={layer.name}
              defaultValue={layer.name}
              title={layer.name}
              maxLength={64}
              className="min-w-0 flex-1 truncate rounded bg-transparent px-0.5"
              onFocus={() => onSelect(layer.id)}
              onBlur={(event) => {
                const name = event.currentTarget.value.trim();
                if (name && name !== layer.name) patch(layer.id, { name });
                else event.currentTarget.value = layer.name;
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape")
                  event.currentTarget.value = layer.name;
                if (event.key === "Enter" || event.key === "Escape")
                  event.currentTarget.blur();
              }}
            />
            <button
              type="button"
              className={button}
              aria-label="上移"
              disabled={index === 0}
              onClick={() => move(layer.id, index - 1)}
            >
              <ArrowUp size={13} />
            </button>
            <button
              type="button"
              className={button}
              aria-label="下移"
              disabled={index === ordered.length - 1}
              onClick={() => move(layer.id, index + 1)}
            >
              <ArrowDown size={13} />
            </button>
            <button
              type="button"
              className={button}
              aria-label={layer.visible ? "隐藏图层" : "显示图层"}
              onClick={() => patch(layer.id, { visible: !layer.visible })}
            >
              <Visibility size={13} />
            </button>
            <button
              type="button"
              className={button}
              aria-label={layer.locked ? "解锁图层" : "锁定图层"}
              onClick={() => patch(layer.id, { locked: !layer.locked })}
            >
              <LockIcon size={13} />
            </button>
            <button
              type="button"
              className={button}
              aria-label="删除图层"
              disabled={layer.locked}
              title={layer.locked ? "请先解锁图层" : undefined}
              onClick={async () => {
                if (
                  await confirm({
                    title: "删除图层",
                    description: `删除“${layer.name}”？`,
                    confirmLabel: "删除",
                  })
                )
                  onChange(layers.filter((item) => item.id !== layer.id));
              }}
            >
              <Trash2 size={13} />
            </button>
          </div>
        );
      })}
      {dialog}
    </aside>
  );
}
