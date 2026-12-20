import type { ImageActionSettingsProps } from "@zora/addon-sdk";
import { useEffect, useId, useState } from "react";
import { imageActionDescriptor } from "../addon.js";
import {
  type Definition,
  type Field,
  type RunningHubSource,
  imageActionSourceSchema,
  isMedia,
  isSingleImageAction,
} from "../workflow.js";
import { FieldControl, RunningHubSelect, inputClass } from "./field-control.js";
import {
  bindingError,
  readImageActionCatalog,
} from "./image-action-binding.js";

export function ImageActionSettings({
  action,
  token,
  variant,
  setVariant,
  saved,
  onSave,
  Save,
}: ImageActionSettingsProps<React.ReactElement>) {
  const id = useId();
  const [definitions, setDefinitions] = useState<Definition[]>();
  const [loadError, setLoadError] = useState(false);
  const [source, setSource] = useState(
    () => imageActionSourceSchema.safeParse(saved).data,
  );
  useEffect(() => {
    let active = true;
    void readImageActionCatalog(token).then(
      ({ definitions }) => {
        if (active) setDefinitions(definitions);
      },
      () => {
        if (active) setLoadError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [token]);
  const kind =
    variant ??
    source?.variant ??
    definitions?.find((item) => item.id === source?.definitionId)?.sourceType ??
    "workflow";
  useEffect(() => {
    if (variant === undefined && (definitions || loadError)) setVariant(kind);
  }, [definitions, loadError, kind, variant, setVariant]);
  const options =
    definitions?.filter(
      (item) =>
        !item.archived &&
        (item.sourceType ?? "workflow") === kind &&
        item.fields.filter((field) => field.kind === "image").length >=
          (isSingleImageAction(action) ? 1 : 2) &&
        (action !== "repaint" ||
          item.fields.some((field) => field.kind === "text")),
    ) ?? [];
  const definition = options.find((item) => item.id === source?.definitionId);
  const imageFields =
    definition?.fields.filter((field) => field.kind === "image") ?? [];
  const error =
    definitions && source ? bindingError(action, source, definitions) : "";
  const map = source?.map;
  const patch = (value: Partial<RunningHubSource["map"]>) => {
    if (source) setSource({ ...source, map: { ...source.map, ...value } });
  };
  const maskChannel =
    (action === "repaint" || action === "expand") &&
    kind === "workflow" &&
    definition?.fields.find(
      (field) =>
        field.classType === "LoadImageMask" &&
        field.fieldName === "channel" &&
        field.nodeId ===
          definition.fields.find(({ slotId }) => slotId === map?.mask)?.nodeId,
    );
  const fieldOptions = (fields: Field[]) =>
    fields.map((field) => (
      <option key={field.slotId} value={field.slotId}>
        {field.label}
      </option>
    ));
  return (
    <>
      {(kind === "workflow" || kind === "app") && (
        <label htmlFor={`${id}-definition`} className="grid gap-1">
          {kind === "app" ? "AI 应用" : "工作流"}
          <RunningHubSelect
            id={`${id}-definition`}
            className={inputClass}
            value={definition ? `${definition.id}:${source?.revision}` : ""}
            onChange={(event) => {
              const item = options.find(
                (option) =>
                  `${option.id}:${option.revision}` ===
                  event.currentTarget.value,
              );
              setSource(
                item
                  ? {
                      type: imageActionDescriptor.sourceType,
                      variant: item.sourceType ?? "workflow",
                      definitionId: item.id,
                      revision: item.revision,
                      map: { image: "" },
                    }
                  : undefined,
              );
            }}
          >
            <option value="">
              {options.length ? "请选择" : "暂无可用定义"}
            </option>
            {options.map((item) => (
              <option key={item.id} value={`${item.id}:${item.revision}`}>
                {item.name} · v{item.revision}
              </option>
            ))}
          </RunningHubSelect>
        </label>
      )}
      {definition && map && (
        <>
          <label htmlFor={`${id}-source`} className="grid gap-1">
            原图字段
            <RunningHubSelect
              id={`${id}-source`}
              className={inputClass}
              value={map.image}
              onChange={(event) => patch({ image: event.currentTarget.value })}
            >
              <option value="">请选择</option>
              {fieldOptions(imageFields)}
            </RunningHubSelect>
          </label>
          {!isSingleImageAction(action) && (
            <>
              <label htmlFor={`${id}-mask`} className="grid gap-1">
                蒙版字段
                <RunningHubSelect
                  id={`${id}-mask`}
                  className={inputClass}
                  value={map.mask ?? ""}
                  onChange={(event) =>
                    patch({ mask: event.currentTarget.value })
                  }
                >
                  <option value="">请选择</option>
                  {fieldOptions(
                    imageFields.filter((field) => field.slotId !== map.image),
                  )}
                </RunningHubSelect>
              </label>
              {(action === "repaint" || action === "expand") && (
                <p className="text-xs text-muted-foreground">
                  {action === "expand"
                    ? "扩图会生成黑白 PNG 蒙版，白色为外延区域，黑色保留原图。"
                    : "上传黑白 PNG，白色重绘，黑色保留。"}
                  {kind === "app"
                    ? "AI 应用不会自动改写内部蒙版通道，请确认蒙版字段按图像亮度或 RGB 白色区域读取；如有通道选项，请选择红通道或亮度通道。"
                    : "请选择读取图像亮度的蒙版输入。"}
                </p>
              )}
              {action === "erase" && (
                <label htmlFor={`${id}-mask-format`} className="grid gap-1">
                  蒙版格式
                  <RunningHubSelect
                    id={`${id}-mask-format`}
                    className={inputClass}
                    value={map.maskFormat ?? ""}
                    onChange={(event) =>
                      patch({
                        maskFormat: (event.currentTarget.value ||
                          undefined) as typeof map.maskFormat,
                      })
                    }
                  >
                    <option value="">请选择</option>
                    <option value="transparent-brush">白底 · 透明笔刷</option>
                    <option value="white-brush">黑底 · 白色笔刷</option>
                  </RunningHubSelect>
                </label>
              )}
            </>
          )}
          {(action === "repaint" ||
            (action === "expand" &&
              definition.fields.some(({ kind }) => kind === "text"))) && (
            <label htmlFor={`${id}-prompt`} className="grid gap-1">
              {action === "expand" ? "扩图描述字段（选填）" : "重绘描述字段"}
              <RunningHubSelect
                id={`${id}-prompt`}
                className={inputClass}
                value={map.prompt ?? ""}
                onChange={(event) =>
                  patch({ prompt: event.currentTarget.value || undefined })
                }
              >
                <option value="">请选择</option>
                {fieldOptions(
                  definition.fields.filter((field) => field.kind === "text"),
                )}
              </RunningHubSelect>
            </label>
          )}
          {definition.fields
            .filter(
              (field) =>
                !isMedia(field) &&
                ((action !== "repaint" && action !== "expand") ||
                  field.slotId !== map.prompt) &&
                (!maskChannel || field.slotId !== maskChannel.slotId),
            )
            .map((field) => (
              <FieldControl
                key={field.slotId}
                id={`${id}-${field.slotId}`}
                field={field}
                value={map.params?.[field.slotId] ?? field.defaultValue}
                set={(value) => {
                  const params = { ...map.params };
                  if (value === undefined) delete params[field.slotId];
                  else params[field.slotId] = value;
                  patch({ params });
                }}
              />
            ))}
        </>
      )}
      {(error || loadError || (saved && !source)) && (
        <p role="alert" className="text-destructive">
          {loadError
            ? "读取 RunningHub 来源失败。"
            : error || "来源已失效，请重新选择并绑定。"}
        </p>
      )}
      <Save
        disabled={!source || !definitions || !definition || !!error}
        onClick={() => source && onSave(source)}
      />
    </>
  );
}
