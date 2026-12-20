import { sanitizeErrorMessage } from "@/lib/error-message";
import { localMediaUrl } from "@/lib/local-media-url";
import {
  type ImageExpandResolution,
  expandResolutionSupport,
  imageToolModelBindingFor,
} from "@zora/shared";
import { useEffect, useRef, useState } from "react";
import {
  type ExpandFrame,
  type ExpandPresetId,
  computeContainedImageRect,
  computeExpandPads,
  emptyExpandPads,
  expandOutputSize,
  expandPresets,
  expandedImageRect,
} from "../utils/expand-geometry";
import {
  findBoundImageToolModel,
  usePreparedImageActionSource,
} from "../utils/prepared-image-action-source";
import { stableKey } from "../utils/sync";
import { useWorkflowCanvas } from "../workflow-context";
import { ExpandCanvasOverlay } from "./expand-canvas-overlay";
import { ExpandControlPanel } from "./expand-control-panel";

export function ImageExpandEditor({
  assetId,
  nodeId,
  frame,
  settingsOpen,
  onSettings,
  onClose,
}: {
  assetId: string;
  nodeId: string;
  frame: ExpandFrame;
  settingsOpen: boolean;
  onSettings: (trigger: HTMLElement) => void;
  onClose: () => void;
}) {
  const { accessToken, actions, imageModels, runImageAction } =
    useWorkflowCanvas();
  const source = actions?.expand;
  const { current: prepared, sourceLoading } = usePreparedImageActionSource(
    stableKey([source, accessToken, assetId]),
    accessToken,
    "expand",
    source,
    "扩图来源无法加载。",
  );
  const [natural, setNatural] = useState<{ width: number; height: number }>();
  const [loadError, setLoadError] = useState("");
  const [pads, setPads] = useState(emptyExpandPads);
  const [preset, setPreset] = useState<ExpandPresetId | undefined>("original");
  const [resolution, setResolution] = useState<ImageExpandResolution>("2k");
  const [note, setNote] = useState("");
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth && img.naturalHeight)
        setNatural({ width: img.naturalWidth, height: img.naturalHeight });
      else setLoadError("无法读取原图尺寸。");
    };
    img.onerror = () => setLoadError("无法加载原图，请重试。");
    img.src = localMediaUrl("", assetId);
    return () => {
      img.onload = null;
      img.onerror = null;
    };
  }, [assetId]);

  useEffect(() => {
    function close(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.keyCode === 229 ||
        settingsOpen ||
        submitting.current
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [onClose, settingsOpen]);

  const model = findBoundImageToolModel(imageModels, source);
  const modelReady = model && imageToolModelBindingFor(model, "expand");
  const { supports4k } = expandResolutionSupport(
    modelReady ? model?.imageCapabilities : undefined,
  );
  const effectiveResolution = supports4k ? resolution : "2k";
  useEffect(() => {
    if (!supports4k) setResolution("2k");
  }, [supports4k]);

  const sourceError =
    prepared?.error ??
    (source && !sourceLoading && !modelReady && !prepared?.result
      ? "扩图来源不可用，请重新配置。"
      : "");
  const image =
    natural && computeContainedImageRect(frame, natural.width, natural.height);
  const outer = image ? expandedImageRect(image, pads, image.scale) : frame;
  const size = natural && expandOutputSize(natural.width, natural.height, pads);
  const canSubmit = Boolean(
    runImageAction &&
      source &&
      (modelReady || prepared?.result) &&
      size?.hasPadding &&
      !size.tooBig &&
      note.trim().length <= 2000 &&
      !busy,
  );

  function applyPreset(next: ExpandPresetId) {
    setPreset(next);
    if (natural) {
      const ratio = expandPresets.find((item) => item.id === next)?.ratio ?? 0;
      setPads(computeExpandPads(natural.width, natural.height, ratio));
    }
  }

  async function submit() {
    if (!canSubmit || !runImageAction || !source || !size || submitting.current)
      return;
    submitting.current = true;
    setBusy(true);
    setError("");
    let queued = false;
    try {
      await runImageAction(
        {
          kind: "expand",
          sourceNodeId: nodeId,
          imageAssetId: assetId,
          expand: pads,
          resolution: effectiveResolution,
          note: note.trim(),
          source,
        },
        undefined,
        {
          targetAspectRatio: `${size.outW}:${size.outH}`,
          prepared: prepared?.result,
          onQueued() {
            queued = true;
            onClose();
          },
        },
      );
    } catch (error) {
      if (!queued)
        setError(sanitizeErrorMessage(error, "扩图无法提交，请重试。"));
    } finally {
      submitting.current = false;
      if (!queued) setBusy(false);
    }
  }

  return (
    <>
      {image && size && (
        <ExpandCanvasOverlay
          image={image}
          outer={outer}
          pads={pads}
          tooBig={size.tooBig}
          disabled={busy}
          onPad={(side, value) => {
            if (pads[side] === value) return;
            setPads((current) => ({ ...current, [side]: value }));
            setPreset(undefined);
          }}
        />
      )}
      <ExpandControlPanel
        outer={outer}
        preset={preset}
        resolution={source?.type === "model" ? effectiveResolution : undefined}
        supports4k={supports4k}
        note={note}
        size={size}
        sourceLabel={modelReady ? model?.displayName : prepared?.result?.label}
        sourceLoading={sourceLoading}
        unbound={!source}
        error={loadError || error || sourceError}
        loading={!natural && !loadError}
        submitting={busy}
        canSubmit={canSubmit}
        onPreset={applyPreset}
        onResolution={setResolution}
        onNote={setNote}
        onSettings={onSettings}
        onClose={onClose}
        onSubmit={() => void submit()}
      />
    </>
  );
}
