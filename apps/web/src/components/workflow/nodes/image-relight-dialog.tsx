// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { useEffect, useRef, useState } from "react";
import {
  type VisualToolProps,
  useVisualImageModel,
  useVisualImageSubmission,
} from "../hooks/use-visual-image-edit";
import {
  RELIGHT_GEOM_LONG_EDGE,
  RelightLiveRenderer,
  buildHeuristicGeometry,
  renderFallback2D,
  resolveRelightLightUniforms,
} from "../utils/relight-live-renderer";
import {
  BRIGHTNESS_STOPS,
  DEFAULT_LIGHTING_SETTINGS,
  type LightViewMode,
  type LightingSettings,
  MAIN_LIGHT_PRESETS,
  RIM_PRESETS,
  TEMPERATURE_STOPS,
  azElToPosition,
} from "../utils/relight-math";
import {
  buildRelightPrompt,
  summarizeRelightSettings,
} from "../utils/relight-prompt";
import { loadSameOriginImageBitmap } from "../utils/same-origin-image";
import { useWorkflowCanvas } from "../workflow-context";
import { VisualImageModelPicker } from "./image-marker-editor";
import { RelightSphere } from "./relight-sphere";

function RelightLivePreview({
  assetId,
  settings,
  onSourceRatio,
}: {
  assetId: string;
  settings: LightingSettings;
  onSourceRatio: (ratio: string) => void;
}) {
  const { accessToken } = useWorkflowCanvas();
  const gpu = useRef<HTMLCanvasElement>(null);
  const fallback = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<RelightLiveRenderer | null>(null);
  const bitmap = useRef<ImageBitmap | null>(null);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState("");
  const [gpuActive, setGpuActive] = useState(false);
  useEffect(() => {
    const canvas = gpu.current;
    const fallbackCanvas = fallback.current;
    if (!canvas) return;
    const controller = new AbortController();
    const useFallback = () => {
      renderer.current?.dispose();
      renderer.current = null;
      setNotice("实时预览已切换为 2D 光照示意。");
      setGpuActive(false);
    };
    const lost = (event: Event) => {
      event.preventDefault();
      useFallback();
    };
    canvas.addEventListener("webglcontextlost", lost);
    void loadSameOriginImageBitmap(
      assetId,
      accessToken,
      controller.signal,
      540,
      (width, height) => {
        if (width > 0 && height > 0) onSourceRatio(`${width}:${height}`);
      },
    )
      .then((image) => {
        if (controller.signal.aborted) {
          image.close();
          return;
        }
        bitmap.current = image;
        const sample = document.createElement("canvas");
        try {
          const scale =
            RELIGHT_GEOM_LONG_EDGE / Math.max(image.width, image.height);
          sample.width = Math.max(1, Math.round(image.width * scale));
          sample.height = Math.max(1, Math.round(image.height * scale));
          const ctx = sample.getContext("2d", { willReadFrequently: true });
          if (!ctx) throw new Error("无法读取预览像素。");
          ctx.drawImage(image, 0, 0, sample.width, sample.height);
          const pixels = ctx.getImageData(0, 0, sample.width, sample.height);
          renderer.current = new RelightLiveRenderer(canvas);
          renderer.current.setSource(
            image,
            buildHeuristicGeometry(pixels.data, pixels.width, pixels.height),
          );
          setGpuActive(true);
        } catch {
          useFallback();
        } finally {
          sample.width = sample.height = 1;
        }
        setReady(true);
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setNotice(sanitizeErrorMessage(error, "无法加载实时预览。"));
      });
    return () => {
      controller.abort();
      canvas.removeEventListener("webglcontextlost", lost);
      renderer.current?.dispose();
      renderer.current = null;
      bitmap.current?.close();
      bitmap.current = null;
      canvas.width = canvas.height = 1;
      if (fallbackCanvas) fallbackCanvas.width = fallbackCanvas.height = 1;
    };
  }, [accessToken, assetId, onSourceRatio]);
  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => {
      const image = bitmap.current;
      if (!image) return;
      if (gpuActive && renderer.current) {
        try {
          renderer.current.render(
            image.width,
            image.height,
            resolveRelightLightUniforms(settings),
            "interactive",
          );
          return;
        } catch {
          renderer.current.dispose();
          renderer.current = null;
          setGpuActive(false);
          setNotice("实时预览已切换为 2D 光照示意。");
        }
      }
      try {
        if (fallback.current)
          renderFallback2D(fallback.current, image, settings);
      } catch (error) {
        setNotice(sanitizeErrorMessage(error, "浏览器无法绘制打光预览。"));
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [gpuActive, ready, settings]);
  return (
    <div>
      <div className="grid aspect-video place-items-center overflow-hidden rounded-lg border border-border bg-muted">
        <canvas
          hidden={!ready || !gpuActive}
          ref={gpu}
          aria-label="WebGL2 打光预览"
          className="max-h-[155px] max-w-full object-contain"
        />
        <canvas
          hidden={!ready || gpuActive}
          ref={fallback}
          aria-label="2D 打光预览"
          className="max-h-[155px] max-w-full object-contain"
        />
        {!ready && (
          <span className="text-xs text-muted-foreground">
            {notice ? "请使用下方光球调整光位" : "正在加载打光预览…"}
          </span>
        )}
      </div>
      {notice && (
        <output className="mt-1 text-xs text-muted-foreground">{notice}</output>
      )}
    </div>
  );
}

const rimLabels = {
  back_0: "正背光",
  top_back_45: "顶背光",
  low_back_45: "底背光",
};

export function ImageRelightDialog({
  node,
  assetId,
  onClose,
}: VisualToolProps) {
  const [settings, setSettings] = useState(DEFAULT_LIGHTING_SETTINGS);
  const [sourceRatio, setSourceRatio] = useState<string>();
  const [extra, setExtra] = useState("");
  const [view, setView] = useState<LightViewMode>("perspective");
  const selection = useVisualImageModel(node);
  const submission = useVisualImageSubmission(node.id, assetId, onClose);
  const change = (patch: Partial<LightingSettings>) =>
    setSettings((current) => ({ ...current, ...patch }));
  const prompt = buildRelightPrompt(settings, extra);
  const temperatures: number[] = TEMPERATURE_STOPS.map(({ value }) => value);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        data-workflow-visual-dialog=""
        data-workflow-local-editor=""
        className="workflow-visual-dialog z-[115] max-h-[calc(100dvh-32px)] overflow-y-auto sm:max-w-3xl"
      >
        <div className="grid gap-1">
          <DialogTitle>3D 打光台</DialogTitle>
          <DialogDescription>
            拖动光球调整光位，按住 Shift 可拖动背半球。
          </DialogDescription>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid content-start gap-2">
            <RelightLivePreview
              assetId={assetId}
              settings={settings}
              onSourceRatio={setSourceRatio}
            />
            <RelightSphere settings={settings} view={view} onChange={change} />
            <div
              className="text-center text-xs text-muted-foreground"
              aria-live="polite"
            >
              {summarizeRelightSettings(settings)}
            </div>
            <div className="flex flex-wrap justify-center gap-1">
              {MAIN_LIGHT_PRESETS.map(
                ({ key, label, azimuthDeg, elevationDeg }) => (
                  <button
                    type="button"
                    key={key}
                    className="workflow-visual-control"
                    onClick={() =>
                      change({ main: azElToPosition(azimuthDeg, elevationDeg) })
                    }
                  >
                    {label}
                  </button>
                ),
              )}
              <button
                type="button"
                className="workflow-visual-control"
                onClick={() =>
                  setView(view === "front" ? "perspective" : "front")
                }
              >
                {view === "front" ? "透视" : "正视"}
              </button>
            </div>
          </div>
          <div className="grid content-start gap-3">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={settings.rimEnabled}
                onChange={(event) =>
                  change({ rimEnabled: event.target.checked })
                }
                className="accent-neutral-500"
              />
              轮廓光
            </label>
            <div className="flex flex-wrap gap-1">
              {Object.entries(RIM_PRESETS).map(
                ([key, { azimuthDeg, elevationDeg }]) => (
                  <button
                    type="button"
                    key={key}
                    className="workflow-visual-control"
                    disabled={!settings.rimEnabled}
                    onClick={() =>
                      change({ rim: azElToPosition(azimuthDeg, elevationDeg) })
                    }
                  >
                    {rimLabels[key as keyof typeof rimLabels]}
                  </button>
                ),
              )}
            </div>
            <div className="flex gap-1" aria-label="光质">
              {(["soft", "hard"] as const).map((hardness) => (
                <button
                  key={hardness}
                  type="button"
                  className="workflow-visual-control"
                  aria-pressed={settings.hardness === hardness}
                  onClick={() => change({ hardness })}
                >
                  {hardness === "soft" ? "柔光" : "硬光"}
                </button>
              ))}
            </div>
            <label className="grid gap-1">
              亮度 · {settings.brightness}%
              <input
                aria-label="亮度"
                aria-valuetext={`${settings.brightness}%`}
                type="range"
                min="0"
                max={BRIGHTNESS_STOPS.length - 1}
                value={BRIGHTNESS_STOPS.findIndex(
                  ({ value }) => value === settings.brightness,
                )}
                onChange={(event) =>
                  change({
                    brightness:
                      BRIGHTNESS_STOPS[event.target.valueAsNumber]?.value ??
                      settings.brightness,
                  })
                }
              />
            </label>
            <label className="grid gap-1">
              色温 · {settings.temperature} K
              <input
                aria-label="色温"
                aria-valuetext={`${settings.temperature} K`}
                type="range"
                min="0"
                max={temperatures.length - 1}
                value={temperatures.indexOf(settings.temperature)}
                onChange={(event) =>
                  change({
                    temperature:
                      temperatures[event.target.valueAsNumber] ??
                      settings.temperature,
                  })
                }
              />
            </label>
            <details>
              <summary className="cursor-pointer">布光提示词预览</summary>
              <div className="max-h-28 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap">
                {prompt}
              </div>
            </details>
            <label className="grid gap-1">
              补充提示词（选填）
              <textarea
                rows={2}
                maxLength={500}
                className="workflow-visual-control py-1.5"
                value={extra}
                onChange={(event) => setExtra(event.target.value)}
              />
            </label>
            <VisualImageModelPicker
              selection={selection}
              busy={submission.busy}
              onError={submission.setError}
            />
            {submission.error && <p role="alert">{submission.error}</p>}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="workflow-visual-control"
                onClick={() => {
                  setSettings(DEFAULT_LIGHTING_SETTINGS);
                  setExtra("");
                  setView("perspective");
                }}
              >
                重置
              </button>
              <button
                type="button"
                className="workflow-visual-control workflow-visual-submit"
                disabled={submission.busy || !selection.model}
                onClick={() => {
                  if (selection.model)
                    void submission.submit({
                      label: "重打光图",
                      sourceRatio,
                      prompt,
                      modelId: selection.model.id,
                    });
                }}
              >
                {submission.busy ? "正在提交…" : "生成重打光图"}
              </button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
