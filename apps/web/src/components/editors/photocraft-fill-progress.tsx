// Adapted from zhengxinlan1995-code/Atelier-Canvas (PhotoCraftFillBar.tsx, MIT).
import { fillPreviewPosition } from "@/lib/photocraft/fill-geometry";
import type { FillProgress } from "@/lib/photocraft/photocraft-context";
import type { PhotoCraftSelection } from "@zora/shared";
import { Sparkles } from "lucide-react";

const labels: Record<FillProgress["stage"], string> = {
  snapshotting: "正在读取选区",
  submitting: "正在提交填充",
  running: "模型生成中",
  applying: "正在写入选区",
  canceling: "正在取消",
};

export function PhotoCraftFillProgress({
  selection,
  progress,
  onCancel,
}: {
  selection: PhotoCraftSelection;
  progress: FillProgress;
  onCancel: () => void;
}) {
  const { viewport, screen } = selection;
  const preview = progress.preview;
  const x = Math.max(0, screen.x - viewport.x);
  const y = Math.max(0, screen.y - viewport.y);
  const right = Math.min(viewport.width, screen.x + screen.width - viewport.x);
  const bottom = Math.min(
    viewport.height,
    screen.y + screen.height - viewport.y,
  );
  const centerX = Math.min(
    Math.max(100, (x + right) / 2),
    Math.max(100, viewport.width - 100),
  );
  const centerY = Math.min(
    Math.max(48, (y + bottom) / 2),
    Math.max(48, viewport.height - 48),
  );
  return (
    <div
      data-photocraft-fill-progress=""
      className="pc-fill-progress"
      style={{
        left: viewport.x,
        top: viewport.y,
        width: viewport.width,
        height: viewport.height,
      }}
    >
      {preview && (
        <span
          className="absolute"
          style={{
            ...fillPreviewPosition(selection, preview.crop),
            background: `center / 100% 100% no-repeat url("${preview.url}")`,
          }}
        />
      )}
      <div className="pc-fill-capsule" style={{ left: centerX, top: centerY }}>
        <output className="pc-fill-row">
          <Sparkles size={15} />
          {labels[progress.stage]}
        </output>
        <progress aria-label="填充进度" />
        <button
          type="button"
          className="pc-fill-button"
          disabled={
            progress.stage === "applying" || progress.stage === "canceling"
          }
          onClick={onCancel}
        >
          取消生成
        </button>
      </div>
    </div>
  );
}
