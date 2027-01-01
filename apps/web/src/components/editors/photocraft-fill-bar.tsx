// Adapted from zhengxinlan1995-code/Atelier-Canvas (PhotoCraftFillBar.tsx, MIT).
"use client";

import { mediaModelGroups } from "@/components/media/media-model-groups";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ProviderLogo } from "@/components/ui/motif/provider-logo";
import { subscribeModelDirectoryChanges } from "@/lib/model-directory-sync";
import { fillBarPosition } from "@/lib/photocraft/fill-geometry";
import { fetchImageModels } from "@/lib/server-api/workspace";
import {
  type ImageModelInfo,
  PHOTOCRAFT_FILL_MAX_REFERENCE_BYTES,
  type PhotoCraftFillOptions,
  type PhotoCraftSelection,
  imageToolModelBindingFor,
  isPhotoCraftFillModelSupported,
  photoCraftMaxReferenceImages,
  resolveRegionEditStrategy,
} from "@zora/shared";
import {
  ChevronDown,
  Expand,
  Plus,
  Redo2,
  Sparkles,
  Undo2,
  X,
} from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

type Choice = { value: string; label: string; note?: string };
type ChoiceGroup = {
  id: string;
  label: string;
  icon: ReactNode;
  choices: Choice[];
};

function FillPicker({
  label,
  value,
  choices = [],
  groups = [],
  onChange,
}: {
  label: string;
  value: string;
  choices?: Choice[];
  groups?: ChoiceGroup[];
  onChange: (value: string) => void;
}) {
  const selectedGroup = groups.find((group) =>
    group.choices.some((item) => item.value === value),
  );
  const selected = (selectedGroup?.choices ?? choices).find(
    (item) => item.value === value,
  );
  const duplicate =
    !!selected &&
    groups.some(
      (group) =>
        group !== selectedGroup &&
        group.choices.some((item) => item.label === selected.label),
    );
  const selectedLabel =
    duplicate && selectedGroup
      ? `${selected.label} · ${selectedGroup.label}`
      : (selected?.label ?? label);
  const renderChoice = (item: Choice) => (
    <DropdownMenuRadioItem
      key={item.value}
      value={item.value}
      className="pc-fill-menu-item"
    >
      <span className="truncate">{item.label}</span>
      {item.note && (
        <span className="ml-auto shrink-0 text-xs opacity-65">{item.note}</span>
      )}
    </DropdownMenuRadioItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        type="button"
        aria-label={label}
        className="pc-fill-button"
        disabled={!choices.length && !groups.length}
      >
        <span className="truncate">{selectedLabel}</span>
        <ChevronDown size={12} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-photocraft-fill-portal=""
        positionerClassName="z-[9990]"
        className="w-max max-w-[min(360px,90vw)]"
      >
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {choices.map(renderChoice)}
          {groups.map((group, index) => (
            <Fragment key={group.id}>
              {index > 0 && (
                <DropdownMenuSeparator className="mx-1 bg-[var(--pc-fill-line)]" />
              )}
              <DropdownMenuGroup>
                <DropdownMenuLabel className="flex items-center gap-1.5 px-2 py-1.5 text-[11px] font-medium text-[var(--pc-fill-muted)]">
                  {group.icon}
                  <span className="break-all">{group.label}</span>
                </DropdownMenuLabel>
                {group.choices.map(renderChoice)}
              </DropdownMenuGroup>
            </Fragment>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function fillModelGroups(models: ImageModelInfo[]): ChoiceGroup[] {
  const groups = mediaModelGroups(models);
  const directory = new Map(models.map((model) => [model.id, model]));
  return groups.map((group) => ({
    id: group.id,
    label:
      directory.get(group.models[0]?.id ?? "")?.connectionId &&
      groups.some(
        (other) => other.id !== group.id && other.label === group.label,
      )
        ? `${group.label} · ${directory.get(group.models[0]?.id ?? "")?.connectionId}`
        : group.label,
    icon: group.provider ? (
      <ProviderLogo {...group.provider} inferFromProtocol fallback="initial" />
    ) : null,
    choices: group.models.map((item) => ({
      value: item.id,
      label: item.name,
      note:
        resolveRegionEditStrategy(directory.get(item.id)?.imageCapabilities) ===
        "mask"
          ? "透明洞蒙版"
          : "选区参考图",
    })),
  }));
}

function ReferenceChip({
  file,
  remove,
  index,
}: { file: File; remove: () => void; index: number }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return (
    <span className="pc-fill-reference" title={file.name}>
      {url && (
        <span
          className="pc-fill-thumbnail"
          style={{ backgroundImage: `url("${url}")` }}
        />
      )}
      参考图 {index + 1}
      <button
        type="button"
        className="pc-fill-button"
        aria-label={`移除参考图 ${index + 1}`}
        onClick={remove}
      >
        <X size={12} />
      </button>
    </span>
  );
}

export function PhotoCraftFillBar({
  selection,
  hidden,
  feedback,
  canUndo,
  canRedo,
  onCommand,
  onSubmit,
  onSettings,
}: {
  selection: PhotoCraftSelection | null;
  hidden: boolean;
  feedback?: string | undefined;
  canUndo?: boolean | undefined;
  canRedo?: boolean | undefined;
  onCommand: (action: string) => void;
  onSubmit: (
    options: PhotoCraftFillOptions,
    references: File[],
  ) => Promise<boolean>;
  onSettings: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [references, setReferences] = useState<File[]>([]);
  const [models, setModels] = useState<ImageModelInfo[]>();
  const [modelId, setModelId] = useState("");
  const [resolution, setResolution] = useState("");
  const [quality, setQuality] = useState("");
  const [directoryError, setDirectoryError] = useState<string>();
  const [referenceError, setReferenceError] = useState<string>();
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const bar = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const submitting = useRef(false);
  const visible = !!selection && !selection.editing && !hidden;
  const availableWidth = Math.max(1, (selection?.viewport.width ?? 0) - 16);
  const panelWidth = expanded ? Math.min(520, availableWidth) : undefined;

  useEffect(() => {
    if (!expanded) return;
    let revision = 0;
    function refreshModels() {
      const request = ++revision;
      void fetchImageModels(true)
        .then(({ models }) => {
          if (request !== revision) return;
          const eligible = models.filter(
            (model) =>
              isPhotoCraftFillModelSupported(model.imageCapabilities) &&
              imageToolModelBindingFor(model, "repaint"),
          );
          setModels(eligible);
          setModelId((id) =>
            eligible.some((item) => item.id === id)
              ? id
              : (eligible[0]?.id ?? ""),
          );
          setDirectoryError(undefined);
        })
        .catch((error: unknown) => {
          if (request !== revision) return;
          setModels([]);
          setDirectoryError(
            error instanceof Error
              ? error.message
              : "无法读取生图模型，请检查设置。",
          );
        });
    }
    refreshModels();
    const unsubscribe = subscribeModelDirectoryChanges(refreshModels);
    return () => {
      revision++;
      unsubscribe();
    };
  }, [expanded]);

  useLayoutEffect(() => {
    if (!visible || !bar.current) return;
    const element = bar.current;
    const measure = () => {
      const measured = element.getBoundingClientRect();
      const width = panelWidth ?? measured.width;
      const height = measured.height;
      setDimensions((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [panelWidth, visible]);

  const model = models?.find((item) => item.id === modelId);
  const caps = model?.imageCapabilities;
  const maxReferences = photoCraftMaxReferenceImages(caps);
  const binding = model && imageToolModelBindingFor(model, "repaint");
  const resolutions = caps?.resolutions ?? [];
  const qualities = caps?.qualities ?? [];
  const canSubmit = !!binding && references.length <= maxReferences;

  function addFiles(files: File[]) {
    const valid = files.filter(
      (file) =>
        ["image/png", "image/jpeg", "image/webp"].includes(file.type) &&
        file.size > 0 &&
        file.size <= PHOTOCRAFT_FILL_MAX_REFERENCE_BYTES,
    );
    if (valid.length !== files.length) {
      setReferenceError("请添加不超过 10 MB 的 PNG、JPEG 或 WebP 图片。");
      return;
    }
    if (references.length + valid.length > maxReferences) {
      setReferenceError(`当前模型最多可附加 ${maxReferences} 张参考图。`);
      return;
    }
    setReferenceError(undefined);
    setReferences([...references, ...valid]);
  }

  async function generate() {
    if (!canSubmit || !binding || composing.current || submitting.current)
      return;
    submitting.current = true;
    try {
      if (
        await onSubmit(
          {
            binding,
            prompt,
            ...(resolutions.includes(resolution) ? { resolution } : {}),
            ...(qualities.includes(quality) ? { quality } : {}),
          },
          references,
        )
      ) {
        setExpanded(false);
        setPrompt("");
        setReferences([]);
        setReferenceError(undefined);
      }
    } finally {
      submitting.current = false;
    }
  }

  if (!visible || !selection) return null;
  const notice =
    directoryError ??
    (!models
      ? "正在读取可用编辑模型…"
      : models.length === 0
        ? "未配置支持选区编辑的生图模型。"
        : !model
          ? "所选模型已不可用，请选择其他编辑模型。"
          : references.length > maxReferences
            ? `请移除多余的参考图，当前模型最多支持 ${maxReferences} 张。`
            : (referenceError ?? feedback));
  const optionChoices = (
    values: readonly string[],
    defaultValue: string | undefined,
  ): Choice[] => [
    { value: "", label: defaultValue ? `默认（${defaultValue}）` : "默认" },
    ...values.map((value) => ({ value, label: value })),
  ];

  return (
    <div
      ref={bar}
      data-photocraft-fill-bar=""
      className="pc-fill-bar"
      style={{
        ...fillBarPosition(
          selection,
          panelWidth ?? dimensions.width,
          dimensions.height,
        ),
        width: panelWidth,
        maxWidth: availableWidth,
        maxHeight: Math.max(1, selection.viewport.height - 16),
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
    >
      {!expanded ? (
        <div className="pc-fill-row">
          <button
            type="button"
            className="pc-fill-button pc-fill-emphasis"
            onClick={() => {
              setExpanded(true);
              requestAnimationFrame(() => promptInput.current?.focus());
            }}
          >
            <Sparkles size={14} />
            生成式填充
          </button>
          <button
            type="button"
            className="pc-fill-button"
            onClick={() => onCommand("select.transformSelection")}
          >
            <Expand size={13} />
            调整选区
          </button>
          <button
            type="button"
            className="pc-fill-button"
            onClick={() => onCommand("select.deselect")}
          >
            <X size={13} />
            取消选择
          </button>
        </div>
      ) : (
        <form
          className="pc-fill-form"
          onSubmit={(event) => {
            event.preventDefault();
            void generate();
          }}
          onDragOver={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onDrop={(event) => {
            event.preventDefault();
            event.stopPropagation();
            addFiles(Array.from(event.dataTransfer.files));
          }}
        >
          {references.length > 0 && (
            <div className="pc-fill-row flex-wrap">
              {references.map((file, index) => (
                <ReferenceChip
                  key={`${file.name}-${file.lastModified}-${index}`}
                  file={file}
                  index={index}
                  remove={() => {
                    setReferences(references.filter((_, i) => i !== index));
                    setReferenceError(undefined);
                  }}
                />
              ))}
            </div>
          )}
          <div className="pc-fill-row">
            <input
              ref={fileInput}
              type="file"
              className="hidden"
              aria-label="选择参考图片"
              multiple
              accept="image/png,image/jpeg,image/webp"
              onChange={(event) => {
                addFiles(Array.from(event.currentTarget.files ?? []));
                event.currentTarget.value = "";
              }}
            />
            <button
              type="button"
              className="pc-fill-button"
              title="添加参考图"
              aria-label="添加参考图"
              disabled={references.length >= maxReferences}
              onClick={() => fileInput.current?.click()}
            >
              <Plus size={15} />
            </button>
            <div className="pc-fill-field">
              <textarea
                ref={promptInput}
                aria-label="填充提示词"
                rows={1}
                maxLength={2000}
                placeholder="描述要修改的内容，留空补全背景"
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                onCompositionStart={() => {
                  composing.current = true;
                }}
                onCompositionEnd={() => {
                  composing.current = false;
                }}
                onKeyDown={(event) => {
                  if (
                    event.key !== "Enter" ||
                    event.shiftKey ||
                    event.nativeEvent.isComposing ||
                    event.nativeEvent.keyCode === 229 ||
                    composing.current
                  )
                    return;
                  event.preventDefault();
                  void generate();
                }}
                onPaste={(event) => {
                  if (!event.clipboardData.files.length) return;
                  event.preventDefault();
                  addFiles(Array.from(event.clipboardData.files));
                }}
              />
              {prompt && (
                <button
                  type="button"
                  className="pc-fill-button"
                  aria-label="清空提示词"
                  onClick={() => setPrompt("")}
                >
                  <X size={13} />
                </button>
              )}
            </div>
            <button
              type="submit"
              className="pc-fill-button pc-fill-emphasis"
              disabled={!canSubmit}
            >
              生成
            </button>
          </div>
          {!prompt && (
            <p className="pc-fill-hint">留空将自动消除选区内容并重建背景</p>
          )}
          {notice && (
            <div className="pc-fill-notice">
              <output>{notice}</output>
              {!!models && models.length === 0 && (
                <button
                  type="button"
                  className="pc-fill-button"
                  onClick={onSettings}
                >
                  打开模型设置
                </button>
              )}
            </div>
          )}
          <div className="pc-fill-row flex-wrap">
            <FillPicker
              label="生图模型"
              value={modelId}
              onChange={(id) => {
                setModelId(id);
                setResolution("");
                setQuality("");
                setReferenceError(undefined);
              }}
              groups={fillModelGroups(models ?? [])}
            />
            {resolutions.length > 1 && (
              <FillPicker
                label="分辨率"
                value={resolution}
                choices={optionChoices(resolutions, caps?.defaultResolution)}
                onChange={setResolution}
              />
            )}
            {qualities.length > 1 && (
              <FillPicker
                label="质量"
                value={quality}
                choices={optionChoices(qualities, caps?.defaultQuality)}
                onChange={setQuality}
              />
            )}
            <div className="pc-fill-row ml-auto">
              <button
                type="button"
                className="pc-fill-button"
                aria-label="撤销"
                disabled={!canUndo}
                onClick={() => onCommand("undo")}
              >
                <Undo2 size={14} />
              </button>
              <button
                type="button"
                className="pc-fill-button"
                aria-label="重做"
                disabled={!canRedo}
                onClick={() => onCommand("redo")}
              >
                <Redo2 size={14} />
              </button>
              <button
                type="button"
                className="pc-fill-button"
                aria-label="收起填充栏"
                onClick={() => setExpanded(false)}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
