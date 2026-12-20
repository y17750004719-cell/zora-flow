import { Button } from "@/components/ui/button";
import {
  type MjButton,
  classifyMjButton,
  workflowMidjourneyOutput,
} from "@zora/shared";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CircleHelp,
  Copy,
  Hash,
  Maximize,
  PenLine,
  RotateCw,
  Shuffle,
  ZoomOut,
} from "lucide-react";
import { useId, useState } from "react";
import { useMidjourneyActions } from "../hooks/use-midjourney-actions";
import type { WorkflowNode } from "../types";
import { MidjourneyRemixDialog } from "./midjourney-remix-dialog";

const groupLabels = {
  upscale: "放大",
  vary: "变体",
  refine: "微调",
  zoom: "缩放",
  pan: "平移",
  other: "其他",
};

function actionView(button: MjButton, grid: boolean) {
  const capability = classifyMjButton(button);
  const indexed = /^([UV])([1-4])$/i.exec(button.label);
  const text = `${button.label} ${button.customId}`;
  const base = { button, ...capability };
  if (grid && indexed) {
    const upscale = indexed[1]?.toUpperCase() === "U";
    return {
      ...base,
      group: upscale ? "upscale" : "vary",
      quadrant: Number(indexed[2]),
      label: button.label.toUpperCase(),
      Icon: upscale ? Maximize : Shuffle,
    } as const;
  }
  if (/reroll|重抽/i.test(text) || button.emoji === "🔄") {
    return { ...base, group: "tool", label: "重绘", Icon: RotateCw } as const;
  }
  if (/zoom/i.test(text)) {
    const factor = /\b\d+(?:\.\d+)?x\b/i.exec(text)?.[0];
    return {
      ...base,
      group: "zoom",
      label: factor ?? "自定义",
      Icon: ZoomOut,
    } as const;
  }
  if (/pan/i.test(text)) {
    const direction = [
      [/left|⬅/i, "左", ArrowLeft],
      [/right|➡/i, "右", ArrowRight],
      [/up|⬆/i, "上", ArrowUp],
      [/down|⬇/i, "下", ArrowDown],
    ] as const;
    const match = direction.find(([pattern]) =>
      pattern.test(`${text} ${button.emoji}`),
    );
    return {
      ...base,
      group: "pan",
      label: match?.[1] ?? "方向",
      Icon: match?.[2] ?? CircleHelp,
    } as const;
  }
  if (/vary|variation/i.test(text)) {
    const label = /region/i.test(text)
      ? "局部"
      : /strong/i.test(text)
        ? "强烈"
        : /subtle/i.test(text)
          ? "柔和"
          : "变体";
    return { ...base, group: "refine", label, Icon: Shuffle } as const;
  }
  if (capability.single) {
    const label = /creative/i.test(text)
      ? "创意"
      : /subtle/i.test(text)
        ? "柔和"
        : /4x/i.test(text)
          ? "4×"
          : /2x/i.test(text)
            ? "2×"
            : "放大";
    return { ...base, group: "refine", label, Icon: Maximize } as const;
  }
  const label = button.label
    .replace(
      /[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Emoji_Presentation}]|\u200D|\uFE0E|\uFE0F/gu,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();
  return {
    ...base,
    group: "other",
    label: label || "其他动作",
    Icon: CircleHelp,
  } as const;
}

export function MidjourneyActionBar({
  node,
  position,
  card,
  boundary,
  onEdit,
}: {
  node: Pick<WorkflowNode, "id" | "data">;
  position: { x: number; y: number };
  card: { width: number; height: number; aspectRatio?: number };
  boundary: HTMLElement;
  onEdit?(): void;
}) {
  const [remixEnabled, setRemixEnabled] = useState(false);
  const [remix, setRemix] = useState<{
    button: MjButton;
    trigger: HTMLElement;
  }>();
  const [hovered, setHovered] = useState<number>();
  const [focused, setFocused] = useState<number>();
  const [seedOpen, setSeedOpen] = useState(false);
  const seedId = useId();
  const actions = useMidjourneyActions(node);
  const result = workflowMidjourneyOutput(node.data)?.result;
  if (!result) return null;

  const grid = result.resultKind === "grid";
  const views = result.buttons.map((button) => actionView(button, grid));
  const seed = result.seed;
  const quadrant =
    grid && !actions.busy && !remix ? (hovered ?? focused) : undefined;
  const ratio = card.aspectRatio ?? card.width / card.height;
  const imageWidth = Math.min(card.width, card.height * ratio);
  const imageHeight = imageWidth / ratio;
  const hasRemix = views.some((view) => view.remix);
  const actionButton = (view: ReturnType<typeof actionView>) => {
    const index = "quadrant" in view ? view.quadrant : undefined;
    const remixActive = remixEnabled && view.remix;
    const inlineRemixMark = view.group === "tool" && view.remix;
    return (
      <Button
        key={view.button.customId}
        size="sm"
        variant="outline"
        data-mj-remix-active={remixActive || undefined}
        className={`relative min-w-0 px-1.5 data-[mj-remix-active]:border-ring/60 data-[mj-remix-active]:bg-ring/5 ${view.group === "tool" ? "w-[72px]" : ""}`}
        style={{ gridColumnStart: index }}
        disabled={actions.busy || !view.supported}
        title={view.group === "other" ? view.label : undefined}
        onPointerEnter={index ? () => setHovered(index) : undefined}
        onPointerLeave={index ? () => setHovered(undefined) : undefined}
        onFocus={
          index
            ? (event) => {
                if (event.currentTarget.matches(":focus-visible"))
                  setFocused(index);
              }
            : undefined
        }
        onBlur={index ? () => setFocused(undefined) : undefined}
        onClick={(event) => {
          if (remixActive) {
            setRemix({ button: view.button, trigger: event.currentTarget });
          } else {
            void actions.action(view.button);
          }
        }}
      >
        <view.Icon aria-hidden="true" />
        <span className="truncate">{view.label}</span>
        {remixActive && (
          <PenLine
            aria-hidden="true"
            data-mj-remix-mark
            className={`pointer-events-none size-2.5 text-muted-foreground ${inlineRemixMark ? "" : "absolute top-0.5 right-0.5"}`}
          />
        )}
      </Button>
    );
  };

  return (
    <>
      {quadrant && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute overflow-hidden rounded-lg"
          style={{
            left: position.x - imageWidth / 2,
            top: position.y - 8 - (card.height + imageHeight) / 2,
            width: imageWidth,
            height: imageHeight,
          }}
        >
          <div
            data-mj-quadrant={quadrant}
            className="absolute size-1/2 bg-white/15 shadow-[inset_0_0_0_2px_white,inset_0_0_0_3px_#0008]"
            style={{
              left: quadrant % 2 === 0 ? "50%" : 0,
              top: quadrant > 2 ? "50%" : 0,
            }}
          >
            <span className="pointer-events-none absolute top-1.5 left-1.5 grid size-5 place-items-center rounded-md bg-black/70 font-mono text-xs font-semibold text-white">
              {quadrant}
            </span>
          </div>
        </div>
      )}
      <div
        data-mj-action-bar
        className="nodrag nopan nowheel pointer-events-auto absolute w-[450px] rounded-xl border bg-card/95 p-2 shadow-card backdrop-blur-lg"
        style={{
          left: position.x,
          top: position.y,
          transform: "translateX(-50%)",
        }}
        onPointerDown={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <div className="space-y-1">
          {Object.entries(groupLabels).map(([group, label]) => {
            const items = views.filter((view) => view.group === group);
            if (!items.length) return null;
            const indexed = grid && items.some((view) => "quadrant" in view);
            const rows = indexed
              ? [
                  items
                    .filter((view) => "quadrant" in view)
                    .sort((a, b) => a.label.localeCompare(b.label)),
                  items.filter((view) => !("quadrant" in view)),
                ]
              : [items];
            return (
              <fieldset
                key={group}
                className="grid min-w-0 grid-cols-[2rem_minmax(0,1fr)] items-center gap-1.5"
              >
                <legend className="sr-only">{label}</legend>
                <span
                  aria-hidden="true"
                  className="text-xs text-muted-foreground"
                >
                  {label}
                </span>
                <div className="space-y-1">
                  {rows
                    .filter((row) => row.length)
                    .map((row) => (
                      <div
                        key={row[0]?.button.customId}
                        className="grid gap-1"
                        style={{
                          gridTemplateColumns: `repeat(${indexed && "quadrant" in (row[0] ?? {}) ? 4 : Math.min(row.length, 4)}, minmax(0, 1fr))`,
                        }}
                      >
                        {row.map(actionButton)}
                      </div>
                    ))}
                </div>
              </fieldset>
            );
          })}
        </div>
        <div
          className={`flex items-center justify-between gap-1 ${views.some((view) => view.group !== "tool") ? "mt-2 border-t pt-1" : ""}`}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {views.filter((view) => view.group === "tool").map(actionButton)}
            {hasRemix && (
              <button
                type="button"
                role="switch"
                aria-checked={remixEnabled}
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => setRemixEnabled(!remixEnabled)}
              >
                改词
                <span
                  aria-hidden="true"
                  className={`relative h-4 w-7 rounded-full transition-colors motion-reduce:transition-none ${remixEnabled ? "bg-foreground" : "bg-muted ring-1 ring-border"}`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 size-3 rounded-full bg-background shadow-sm transition-transform motion-reduce:transition-none ${remixEnabled ? "translate-x-3" : ""}`}
                  />
                </span>
              </button>
            )}
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {onEdit && (
              <Button
                variant="ghost"
                size="sm"
                className="w-[4.25rem] px-1"
                onClick={onEdit}
              >
                <PenLine /> 提示词
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="w-[4.25rem] px-1"
              aria-expanded={seedOpen}
              aria-controls={seedOpen ? seedId : undefined}
              onClick={() => {
                setSeedOpen(!seedOpen);
                if (!seedOpen && seed === undefined) void actions.seed();
              }}
            >
              <Hash /> Seed
            </Button>
          </div>
        </div>
        {seedOpen && (
          <div
            id={seedId}
            className="flex flex-wrap items-center justify-end gap-1 border-t pt-1 text-xs"
          >
            {seed === undefined ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void actions.seed()}
              >
                获取 Seed
              </Button>
            ) : (
              <>
                <output translate="no" className="notranslate tabular-nums">
                  {seed}
                </output>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="复制 Seed"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(String(seed));
                    } catch {
                      actions.setError("Seed 复制失败。");
                    }
                  }}
                >
                  <Copy /> 复制
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="回填到生成节点"
                  onClick={() => actions.fillSeed(seed)}
                >
                  回填
                </Button>
              </>
            )}
          </div>
        )}
        {actions.error && (
          <p role="alert" className="text-xs text-destructive">
            {actions.error}
          </p>
        )}
        {remix && (
          <MidjourneyRemixDialog
            boundary={boundary}
            trigger={remix.trigger}
            prompt={result.finalPrompt}
            onClose={() => setRemix(undefined)}
            onSubmit={(prompt) => {
              void actions.action(remix.button, prompt);
              setRemix(undefined);
            }}
          />
        )}
      </div>
    </>
  );
}
