import type { ImageActionKind } from "@zora/addon-sdk";
import { MAX_IMAGE_EXPAND_PADDING } from "@zora/addon-sdk/image-size";
import { z } from "zod";
export const scalar = z.union([
  z.string().max(100000),
  z.number().finite(),
  z.boolean(),
]);
export const fieldSchema = z.object({
  slotId: z.string().min(1).max(256),
  nodeId: z.string().min(1),
  fieldName: z.string().min(1),
  classType: z.string().min(1),
  label: z.string().trim().min(1).max(160),
  kind: z.enum(["text", "number", "boolean", "image", "image-url", "select"]),
  required: z.boolean(),
  defaultValue: scalar.optional(),
  options: z
    .array(z.object({ value: z.string().min(1), label: z.string().min(1) }))
    .max(256)
    .optional(),
  min: z.number().finite().optional(),
  max: z.number().finite().optional(),
  step: z.number().positive().optional(),
  maxLength: z.number().int().nonnegative().optional(),
  multiline: z.boolean().optional(),
});
export type Field = z.infer<typeof fieldSchema>;
export type Values = Record<string, string | number | boolean>;
export const sourceType = z.enum(["workflow", "app"]);
export type SourceType = z.infer<typeof sourceType>;
export const remoteSource = z.union([
  z.object({ sourceType: z.literal("app"), webappId: z.string() }),
  z.object({
    sourceType: z.literal("workflow").optional(),
    workflowId: z.string(),
  }),
]);
export type RemoteSource = z.infer<typeof remoteSource>;
export function remoteId(source: RemoteSource) {
  return source.sourceType === "app" ? source.webappId : source.workflowId;
}
export function definitionKey(source: RemoteSource) {
  return source.sourceType === "app"
    ? `app:${source.webappId}`
    : source.workflowId;
}
export function sourceLabel(type?: SourceType) {
  return type === "app" ? "AI 应用" : "工作流";
}
export type Definition = RemoteSource & {
  id: string;
  connectionId: "runninghub";
  archivedAt?: string;
  revision: number;
  name: string;
  fields: Field[];
  signature: string;
  archived: boolean;
};
export type GraphSummary = {
  nodes: { id: string; title: string; classType: string }[];
  edges: { source: string; target: string }[];
  graphUnavailable?: "too-large";
};
export type Preview = GraphSummary &
  RemoteSource & {
    title?: string;
    unsupportedFields?: string[];
    fields: Field[];
    signature: string;
  };
export function workflowId(input: string, type: SourceType = "workflow") {
  const value = input.trim();
  if (/^\d{1,30}$/.test(value)) return value;
  const url = URL.canParse(value) ? new URL(value) : undefined;
  const official =
    url &&
    !url.username &&
    !url.password &&
    ["https://www.runninghub.cn", "https://www.runninghub.ai"].includes(
      url.origin,
    );
  const path = official ? url.pathname : value;
  const workflow = official
    ? path.match(/^\/(?:run\/)?workflow\/(\d{1,30})\/?$/)
    : path.match(/^\/run\/workflow\/(\d{1,30})\/?$/);
  const apiDetail = path.match(
    /^\/call-api\/api-detail\/(\d{1,30})\/?(?:\?([^#]*))?(?:#.*)?$/,
  );
  if (type === "app") {
    if (workflow?.[1])
      throw new Error("这是 AI 工作流链接，请使用「导入 AI 工作流」。");
    const id =
      apiDetail?.[1] ??
      path.match(/^\/(?:run\/ai-app|ai-detail)\/(\d{1,30})\/?$/)?.[1];
    if (!id)
      throw new Error(
        "请输入 AI 应用 ID 或 RunningHub 的 /ai-detail/、/run/ai-app/、/call-api/api-detail/ 链接。",
      );
    return id;
  }
  if (
    /^\/(?:run\/ai-app|ai-detail)(?:\/|$)/.test(path) ||
    (apiDetail &&
      (official ? url.searchParams : new URLSearchParams(apiDetail[2])).get(
        "apiType",
      ) === "4")
  )
    throw new Error("这是 AI 应用链接，请使用「导入 AI 应用」。");
  if (!workflow?.[1])
    throw new Error("请输入原生工作流 ID 或 RunningHub 的 /workflow/ 链接。");
  return workflow[1];
}
export function validateFieldValue(f: Field, value: Field["defaultValue"]) {
  if (value === undefined || value === "") {
    if (f.required) throw new Error(`请填写${f.label}。`);
    if (value === undefined || !["number", "boolean"].includes(f.kind)) return;
  }
  const matchesType =
    f.kind === "number"
      ? typeof value === "number" && Number.isFinite(value)
      : f.kind === "boolean"
        ? typeof value === "boolean"
        : typeof value === "string";
  if (!matchesType) throw new Error(`${f.label}的类型不匹配。`);
  if (
    f.kind === "select" &&
    !f.options?.some((option) => option.value === value)
  )
    throw new Error(`请为${f.label}选择有效选项。`);
  if (typeof value === "number") {
    const steps = f.step && (value - (f.min ?? 0)) / f.step;
    if (
      (f.min !== undefined && value < f.min) ||
      (f.max !== undefined && value > f.max) ||
      (steps !== undefined && Math.abs(steps - Math.round(steps)) > 1e-8)
    )
      throw new Error(`${f.label}不符合数值范围或步长。`);
  }
  if (
    typeof value === "string" &&
    f.maxLength !== undefined &&
    value.length > f.maxLength
  )
    throw new Error(`${f.label}超过最大长度。`);
  if (isMedia(f) && !z.string().uuid().safeParse(value).success)
    throw new Error(`${f.label}需要 Zora 图片素材。`);
}
export function validateValues(
  fields: Field[],
  values: Values,
  preparedSlots?: ReadonlySet<string>,
) {
  for (const key of Object.keys(values))
    if (!fields.some((f) => f.slotId === key))
      throw new Error("包含未知输入。");
  for (const f of fields)
    if (!preparedSlots?.has(f.slotId))
      validateFieldValue(f, values[f.slotId] ?? f.defaultValue);
}
export function isMedia(f: Pick<Field, "kind">) {
  return f.kind === "image" || f.kind === "image-url";
}

export function adjustableUpscaleFields(
  definition: Definition,
  binding: RunningHubSource,
) {
  return definition.fields.filter(
    (field) => field.slotId !== binding.map.image && !isMedia(field),
  );
}

export function initialUpscaleParams(
  definition: Definition,
  binding: RunningHubSource,
): Values {
  return Object.fromEntries(
    adjustableUpscaleFields(definition, binding).flatMap((field) => {
      const value = binding.map.params?.[field.slotId] ?? field.defaultValue;
      return value === undefined ? [] : [[field.slotId, value]];
    }),
  );
}

export function validateUpscaleParams(
  definition: Definition,
  binding: RunningHubSource,
  values: Values,
): string | undefined {
  const fields = adjustableUpscaleFields(definition, binding);
  if (
    Object.keys(values).some(
      (key) => !fields.some((field) => field.slotId === key),
    )
  )
    return "参数字段已变更，请重新绑定。";
  try {
    for (const field of fields) validateFieldValue(field, values[field.slotId]);
  } catch (error) {
    return error instanceof Error ? error.message : "参数无效。";
  }
}

export const imageActionSourceSchema = z.object({
  type: z.literal("runninghub"),
  variant: sourceType.optional(),
  definitionId: z.string().uuid(),
  revision: z.number().int().positive(),
  map: z.object({
    image: z.string().min(1).max(256),
    mask: z.string().min(1).max(256).optional(),
    prompt: z.string().min(1).max(256).optional(),
    maskFormat: z.enum(["transparent-brush", "white-brush"]).optional(),
    params: z.record(z.string().min(1).max(256), scalar).optional(),
  }),
});
export type RunningHubSource = z.infer<typeof imageActionSourceSchema>;

const expandSide = z.number().int().min(0).max(MAX_IMAGE_EXPAND_PADDING);
export const expandPaddingSchema = z
  .strictObject({
    left: expandSide,
    top: expandSide,
    right: expandSide,
    bottom: expandSide,
  })
  .refine(({ left, top, right, bottom }) => left + top + right + bottom > 0);

export const DEFAULT_EXPAND_PROMPT =
  "Seamlessly extend the image into the expanded border, matching the original scene, lighting, perspective, colors, and style while keeping the original region unchanged.";

export function isSingleImageAction(action: ImageActionKind): boolean {
  return action === "cutout" || action === "upscale";
}

export function mappedActionInputs(
  action: ImageActionKind,
  rawSource: unknown,
  definition: Definition | undefined,
  image: string,
  mask?: string,
  note?: string,
  paramOverrides?: Values,
): Values {
  const source = imageActionSourceSchema.safeParse(rawSource).data;
  if (
    !source ||
    !definition ||
    definition.archived ||
    definition.id !== source.definitionId ||
    definition.revision !== source.revision ||
    (source.variant && source.variant !== (definition.sourceType ?? "workflow"))
  )
    throw new Error("来源已失效，请重新选择并绑定。");
  const { map } = source;
  const imageField = (slot?: string) =>
    definition.fields.some(
      (field) => field.slotId === slot && field.kind === "image",
    );
  if (!imageField(map.image)) throw new Error("请选择原图字段。");
  if (
    !isSingleImageAction(action) &&
    (!map.mask ||
      !imageField(map.mask) ||
      map.mask === map.image ||
      (action === "erase" && !map.maskFormat) ||
      (action !== "expand" && !mask))
  )
    throw new Error(
      action === "erase"
        ? "请选择独立的蒙版图像字段和蒙版格式。"
        : "请选择独立的蒙版图像字段。",
    );
  const params = map.params ?? {};
  if (paramOverrides !== undefined && action !== "upscale")
    throw new Error("仅高清任务支持临时参数。");
  if (
    Object.keys(params).some(
      (slot) =>
        !definition.fields.some(
          (field) => field.slotId === slot && !isMedia(field),
        ),
    )
  )
    throw new Error("参数字段已变更，请重新绑定。");
  const values = {
    ...(paramOverrides ?? params),
    [map.image]: image,
  };
  if (!isSingleImageAction(action) && action !== "expand" && map.mask && mask)
    values[map.mask] = mask;
  if (action === "repaint" || (action === "expand" && map.prompt)) {
    if (
      !map.prompt ||
      !definition.fields.some(
        (field) => field.slotId === map.prompt && field.kind === "text",
      )
    )
      throw new Error("请选择有效的描述字段。");
    if (action === "repaint" && !note?.trim())
      throw new Error("请输入重绘描述。");
    values[map.prompt] = note?.trim() || DEFAULT_EXPAND_PROMPT;
  }
  if (paramOverrides !== undefined) {
    const error = validateUpscaleParams(definition, source, paramOverrides);
    if (error) throw new Error(error);
    for (const field of definition.fields)
      validateFieldValue(field, values[field.slotId]);
  } else
    validateValues(
      definition.fields,
      values,
      action === "expand" && map.mask ? new Set([map.mask]) : undefined,
    );
  return values;
}
