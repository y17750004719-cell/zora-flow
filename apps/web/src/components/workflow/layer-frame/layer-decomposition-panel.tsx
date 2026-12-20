import { Button } from "@/components/ui/button";
import { localMediaUrl } from "@/lib/local-media-url";
import type { ImageModelInfo } from "@/lib/server-api";
import {
  type LayerDecompositionOptions,
  MAX_LAYERS_PER_FRAME,
  layerDecompositionOptionsSchema,
  validateLayerDecompositionRequestForCapabilities,
} from "@zora/shared";
import { X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

const bar =
  "nodrag nopan nowheel pointer-events-auto absolute z-20 flex items-center gap-2 rounded-xl border border-border bg-card/95 px-2 py-1.5 shadow-card backdrop-blur-lg";
const field = "min-w-0 rounded-md border bg-background px-2 py-1 text-sm";

export function LayerDecompositionPanel({
  assetId,
  left,
  top,
  width,
  height,
  model,
  settingsOpen,
  onSettings,
  onClose,
  onSubmit,
}: {
  assetId: string;
  left: number;
  top: number;
  width: number;
  height: number;
  model?: ImageModelInfo | undefined;
  settingsOpen: boolean;
  onSettings: (trigger: HTMLElement) => void;
  onClose: () => void;
  onSubmit: (note: string, options?: LayerDecompositionOptions) => void;
}) {
  const [note, setNote] = useState("");
  const [modelId, setModelId] = useState(model?.id);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [options, setOptions] = useState<LayerDecompositionOptions>({});
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [imageError, setImageError] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const advancedId = useId();
  const center = left + width / 2;
  const fit = natural.width
    ? Math.min(width / natural.width, height / natural.height)
    : 0;
  const caps = model?.imageCapabilities?.layerDecompositionOptions;
  const noteLimit = caps?.maxPromptLength ?? 2000;
  if (modelId !== model?.id) {
    setModelId(model?.id);
    setOptions({});
    setAdvancedOpen(false);
    setNote(note.slice(0, noteLimit));
  }
  const tooLong = note.trim().length > noteLimit;
  const [minLayers, maxLayers] = caps?.numLayersRange ?? [
    2,
    MAX_LAYERS_PER_FRAME,
  ];
  const numLayers =
    options.numLayers ??
    options.layers?.length ??
    caps?.defaultNumLayers ??
    minLayers;
  const resolution =
    options.resolution ?? caps?.defaultResolution ?? caps?.resolutions?.[0];
  const aspectRatio =
    options.aspectRatio ?? caps?.defaultAspectRatio ?? caps?.aspectRatios?.[0];
  const hasOptions = Object.values(options).some(
    (value) => value !== undefined,
  );
  const parsed = hasOptions
    ? layerDecompositionOptionsSchema.safeParse(options)
    : undefined;
  const invalid =
    validateLayerDecompositionRequestForCapabilities(
      { note, options: parsed?.data },
      model?.imageCapabilities,
    ) ??
    (parsed && !parsed.success
      ? "请填写每层描述并检查随机种子的范围。"
      : undefined);
  const canSubmit = Boolean(model) && !invalid && !settingsOpen && !imageError;

  useEffect(() => {
    textarea.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (settingsOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229)
        return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [onClose, settingsOpen]);

  function submit() {
    if (canSubmit) onSubmit(note.trim(), parsed?.data);
  }

  function changeLayerCount(count: number) {
    setOptions((current) => ({
      ...current,
      numLayers: count,
      ...(current.layers
        ? {
            layers: Array.from(
              { length: count },
              (_, index) => current.layers?.[index] ?? "",
            ),
          }
        : {}),
    }));
  }

  return (
    <div
      className="pointer-events-none absolute inset-0"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <span hidden data-workflow-local-editor />
      <div
        className="nodrag nopan nowheel pointer-events-auto absolute grid place-items-center overflow-hidden rounded-xl bg-muted"
        style={{ left, top, width, height }}
      >
        <img
          src={localMediaUrl("", assetId)}
          alt="拆图层原图"
          draggable={false}
          style={{
            width: natural.width * fit,
            height: natural.height * fit,
          }}
          onLoad={({ currentTarget }) =>
            setNatural({
              width: currentTarget.naturalWidth,
              height: currentTarget.naturalHeight,
            })
          }
          onError={() => setImageError(true)}
        />
      </div>
      <section
        aria-label="拆图层执行栏"
        className={`${bar} w-max max-w-[95%] -translate-x-1/2 flex-wrap`}
        style={{ left: center, top: top + height + 8 }}
      >
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="关闭拆图层"
          title="关闭拆图层"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
        <span className="h-5 w-px bg-border" aria-hidden="true" />
        <span className="text-sm">{model?.displayName ?? "未绑定模型"}</span>
        <Button
          size="sm"
          variant="ghost"
          onClick={(event) => onSettings(event.currentTarget)}
        >
          更改设置
        </Button>
        <textarea
          ref={textarea}
          aria-label="拆分说明（选填）"
          aria-invalid={tooLong || undefined}
          placeholder="描述怎么拆图层（选填，例如：只拆成背景和人物两层）"
          rows={2}
          maxLength={noteLimit}
          className={field}
          value={note}
          onChange={(event) => setNote(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229
            ) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <Button size="sm" disabled={!canSubmit} onClick={submit}>
          拆图层
        </Button>
        {caps && (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={advancedOpen}
            aria-controls={advancedId}
            onClick={() => setAdvancedOpen(!advancedOpen)}
          >
            进阶选项
            <span className="text-xs text-muted-foreground">
              {[
                caps.numLayersRange && `${numLayers}层`,
                resolution?.toUpperCase(),
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </Button>
        )}
        {invalid && (
          <span role="alert" className="text-sm text-destructive">
            {invalid}
          </span>
        )}
        {imageError && (
          <p role="alert" className="basis-full text-sm text-destructive">
            无法加载拆图层原图。
          </p>
        )}
        {caps && advancedOpen && (
          <div
            id={advancedId}
            className="grid basis-full gap-2 border-t border-border pt-2 text-sm"
          >
            {caps.resolutions?.length ? (
              <fieldset className="flex gap-1">
                <legend>清晰度</legend>
                {caps.resolutions.map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={value === resolution ? "secondary" : "ghost"}
                    aria-pressed={value === resolution}
                    onClick={() =>
                      setOptions({ ...options, resolution: value })
                    }
                  >
                    {value.toUpperCase()}
                  </Button>
                ))}
              </fieldset>
            ) : null}
            {caps.numLayersRange && (
              <label>
                图层数{" "}
                <select
                  className={field}
                  value={numLayers}
                  onChange={(event) =>
                    changeLayerCount(Number(event.currentTarget.value))
                  }
                >
                  {Array.from(
                    { length: maxLayers - minLayers + 1 },
                    (_, index) => minLayers + index,
                  ).map((count) => (
                    <option key={count}>{count}</option>
                  ))}
                </select>
              </label>
            )}
            {caps.aspectRatios?.length ? (
              <label>
                比例{" "}
                <select
                  className={field}
                  value={aspectRatio}
                  onChange={(event) =>
                    setOptions({
                      ...options,
                      aspectRatio: event.currentTarget.value,
                    })
                  }
                >
                  {caps.aspectRatios.map((value) => (
                    <option key={value} value={value}>
                      {value === "auto" ? "自动（跟随原图）" : value}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {caps.supportsNamedLayers && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(options.layers)}
                  onChange={(event) =>
                    setOptions({
                      ...options,
                      layers: event.currentTarget.checked
                        ? Array<string>(numLayers).fill("")
                        : undefined,
                    })
                  }
                />
                逐层描述（选填）
              </label>
            )}
            {options.layers?.map((layer, index) => {
              const label =
                index === 0
                  ? "第 1 层：背景（补全底图）"
                  : `前景层 ${index}（透明背景）`;
              return (
                <label key={label} className="grid gap-1">
                  {label}
                  <input
                    className={field}
                    value={layer}
                    maxLength={caps.maxLayerDescriptionLength ?? 500}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setOptions({
                        ...options,
                        layers: options.layers?.map((text, row) =>
                          row === index ? value : text,
                        ),
                      });
                    }}
                  />
                </label>
              );
            })}
            {caps.supportsSeed && (
              <label>
                随机种子（选填）{" "}
                <input
                  type="number"
                  min={0}
                  max={2_147_483_647}
                  step={1}
                  className={field}
                  value={options.seed ?? ""}
                  onChange={(event) =>
                    setOptions({
                      ...options,
                      seed: event.currentTarget.value
                        ? event.currentTarget.valueAsNumber
                        : undefined,
                    })
                  }
                />
              </label>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
