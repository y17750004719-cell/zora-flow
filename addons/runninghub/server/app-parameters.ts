import { createHash } from "node:crypto";
import { z } from "zod";
import {
  type Field,
  type Preview,
  fieldSchema,
  validateFieldValue,
} from "../workflow.js";

export function fieldSlotId(nodeId: string, fieldName: string) {
  return `rh-${Buffer.from(JSON.stringify([nodeId, fieldName])).toString("base64url")}`;
}

const appSchema = z.object({
  webappName: z.string().trim().min(1),
  accessEncrypted: z.boolean().optional(),
  nodeInfoList: z.array(z.unknown()).max(128),
});
const remoteField = z.object({
  nodeId: z.union([z.string().min(1), z.int().nonnegative()]),
  fieldName: z.string().trim().min(1),
  fieldType: z.string(),
  description: z.string().nullish(),
  fieldData: z.unknown(),
  fieldValue: z.unknown(),
});
const constraintsSchema = fieldSchema
  .pick({
    min: true,
    max: true,
    step: true,
    maxLength: true,
    multiline: true,
  })
  .extend({ required: z.boolean().optional(), default: z.unknown() });
const listItem = z.object({
  index: z.union([z.string().min(1).max(1000), z.int()]),
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().nullish().catch(undefined),
});
const switchItem = listItem.extend({
  name: z.string().nullish(),
  description: z.string().nullish(),
  fastIndex: z.number().finite().nullish(),
});

const comboList = z.tuple([
  z.literal("COMBO"),
  z.object({
    options: z.array(z.string().min(1).max(1000)).min(1).max(256),
    default: z.string().nullish(),
    multiselect: z.literal(false).optional(),
  }),
]);

function parseField(raw: unknown): Field {
  const f = remoteField.parse(raw);
  const kind = {
    IMAGE: "image",
    STRING: "text",
    LIST: "select",
    SWITCH: "select",
    INT: "number",
    FLOAT: "number",
    NUMBER: "number",
    BOOLEAN: "boolean",
  }[f.fieldType];
  if (!kind) throw new Error("参数类型暂不支持。");
  const nodeId = String(f.nodeId);
  const field = {
    slotId: fieldSlotId(nodeId, f.fieldName),
    nodeId,
    fieldName: f.fieldName,
    classType: f.fieldType,
    label: (f.description?.trim() || f.fieldName).slice(0, 160),
    kind,
    required: kind === "image" || kind === "select",
  };
  // Vendor image defaults are upload tokens, not Zora assets.
  if (kind === "image") return fieldSchema.parse(field);

  const data: unknown =
    typeof f.fieldData === "string" && f.fieldData.trim()
      ? JSON.parse(f.fieldData)
      : f.fieldData;
  let defaultValue = f.fieldValue;
  if (kind === "select") {
    let options: { value: string; label: string }[];
    if (f.fieldType === "LIST" && Array.isArray(data) && data[0] === "COMBO") {
      const [, settings] = comboList.parse(data);
      options = settings.options.map((value) => ({ value, label: value }));
      defaultValue ??= settings.default;
    } else {
      const items = z
        .array(z.object({}).catchall(z.unknown()))
        .max(257)
        .parse(data);
      const choices = items.filter(
        (item) => !("default" in item && !("index" in item)),
      );
      if (f.fieldType === "SWITCH") {
        options = choices
          .map((item) => {
            const { index, name, description, fastIndex } =
              switchItem.parse(item);
            const value = String(index);
            const order = fastIndex ?? Number(index);
            return {
              value,
              label:
                (description?.trim() || name?.trim())?.slice(0, 160) || value,
              order: Number.isFinite(order) ? order : Number.POSITIVE_INFINITY,
            };
          })
          .sort((a, b) => a.order - b.order);
      } else {
        options = choices.map((item) => {
          const { index, name, description } = listItem.parse(item);
          const value = String(index);
          return {
            value,
            label: name || description?.trim().slice(0, 160) || value,
          };
        });
      }
      defaultValue ??= items.find((item) => "default" in item)?.default;
    }
    if (
      !options.length ||
      new Set(options.map(({ value }) => value)).size !== options.length
    )
      throw new Error("下拉值无效。");
    const parsed = fieldSchema.parse({
      ...field,
      options,
      ...(defaultValue == null
        ? {}
        : {
            defaultValue: String(
              z.union([z.string(), z.int()]).parse(defaultValue),
            ),
          }),
    });
    if (parsed.defaultValue !== undefined)
      validateFieldValue(parsed, parsed.defaultValue);
    return parsed;
  }
  const {
    required,
    default: fallback,
    ...constraints
  } = constraintsSchema.parse((Array.isArray(data) ? data[1] : data) || {});
  if (
    constraints.min !== undefined &&
    constraints.max !== undefined &&
    constraints.min > constraints.max
  )
    throw new Error("数值范围无效。");
  defaultValue ??= fallback;
  if (
    kind === "number" &&
    typeof defaultValue === "string" &&
    /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(defaultValue)
  )
    defaultValue = Number(defaultValue);
  if (
    f.fieldType === "INT" &&
    defaultValue != null &&
    !Number.isSafeInteger(defaultValue)
  )
    throw new Error("整数默认值无效。");
  if (
    kind === "boolean" &&
    (defaultValue === "true" || defaultValue === "false")
  )
    defaultValue = defaultValue === "true";
  const parsed = fieldSchema.parse({
    ...field,
    ...constraints,
    ...(f.fieldType === "INT" ? { step: constraints.step ?? 1 } : {}),
    required: required ?? false,
    defaultValue: defaultValue ?? undefined,
  });
  validateFieldValue({ ...parsed, required: false }, parsed.defaultValue);
  return parsed;
}

export function inspectApp(webappId: string, raw: unknown): Preview {
  const app = appSchema.safeParse(raw);
  if (!app.success) throw new Error("RunningHub 返回的 AI 应用参数格式无效。");
  if (app.data.accessEncrypted)
    throw new Error("暂不支持需要访问密码的 AI 应用。");
  const fields: Field[] = [];
  const unsupportedFields: string[] = [];
  for (const [index, input] of app.data.nodeInfoList.entries()) {
    try {
      const field = parseField(input);
      if (fields.some(({ slotId }) => slotId === field.slotId))
        throw new Error("字段重复。");
      fields.push(field);
    } catch {
      const known = remoteField.safeParse(input);
      const label = known.success
        ? known.data.fieldName.slice(0, 80)
        : `第 ${index + 1} 项`;
      unsupportedFields.push(
        `${label}：字段类型、格式或约束不受支持，或字段重复。`,
      );
    }
  }
  const signatureFields = fields.map(({ label: _, options, ...field }) => ({
    ...field,
    options: options?.map(({ value }) => value).sort(),
  }));
  signatureFields.sort((a, b) => a.slotId.localeCompare(b.slotId));
  return {
    sourceType: "app",
    webappId,
    title: app.data.webappName.slice(0, 160),
    nodes: [],
    edges: [],
    fields,
    unsupportedFields,
    signature: createHash("sha256")
      .update(JSON.stringify(signatureFields))
      .digest("hex"),
  };
}
