import { cn } from "@/lib/utils";
import { Cpu, Image } from "lucide-react";
import { cloneElement, useId } from "react";
import { gradientMarks } from "./provider-logo-gradient-marks";
import { compactGradientMarks, staticMarks } from "./provider-logo-marks";

const gradients = { ...gradientMarks, ...compactGradientMarks };
export type ProviderLogoId = keyof typeof staticMarks | keyof typeof gradients;

export interface ProviderLogoHint {
  provider?: string | undefined;
  providerId?: string | undefined;
  protocol?: string | undefined;
  model?: string | undefined;
}

type InferenceOptions = {
  inferFromModel?: boolean | undefined;
  inferFromProtocol?: boolean | undefined;
};

const aliases = new Map<string, ProviderLogoId>([
  ["chatgpt", "openai"],
  ["claude", "anthropic"],
  ["googlegenai", "google"],
  ["deepseekofficial", "deepseek"],
  ["doubao", "bytedance"],
  ["volcengine", "bytedance"],
  ["ark", "bytedance"],
  ["seedream", "bytedance"],
  ["seedance", "bytedance"],
  ["keling", "kling"],
  ["kwai", "kling"],
  ["kuaishou", "kling"],
  ["hailuo", "minimax"],
  ["flux", "bfl"],
  ["blackforestlabs", "bfl"],
  ["runwayml", "runway"],
  ["tongyi", "qwen"],
  ["dashscope", "qwen"],
  ["wan", "qwen"],
  ["wanx", "qwen"],
  ["aliyun", "alibaba"],
  ["grok", "xai"],
  ["kimi", "moonshot"],
  ["glm", "zhipu"],
  ["llama", "meta"],
]);

const modelPrefixes: Array<[RegExp, ProviderLogoId]> = [
  [/^(gpt(?:[-_]|$)|o[134](?:[-_.0-9]|$)|dall[-_]?e|sora)/i, "openai"],
  [/^claude/i, "anthropic"],
  [/^(zhenzhen-image-nb(?:[-_]|$)|nano[-_]?banana|gemini)/i, "gemini"],
  [/^zhenzhen-image-g(?:[-_]|$)/i, "openai"],
  [/^(veo|imagen)/i, "google"],
  [/^deepseek/i, "deepseek"],
  [/^(?:dola[-_])?seedream(?:[-_.]|\/|$)/i, "bytedance"],
  [/^seedance(?:[-_.]|\/|$)/i, "bytedance"],
  [/^doubao(?:[-_.]|\/|$)/i, "bytedance"],
  [/^kling/i, "kling"],
  [/^(minimax|hailuo)/i, "minimax"],
  [/^flux/i, "bfl"],
  [/^(runway|gen[-_]?[34])/i, "runway"],
  [/^(qwen|wan(?:[.0-9_-]|x|$))/i, "qwen"],
  [/^grok/i, "xai"],
  [/^glm/i, "zhipu"],
  [/^kimi/i, "moonshot"],
];

const protocolMarks = new Map<string, ProviderLogoId>([
  ["gemini", "gemini"],
  ["openaiimage", "openai"],
  ["openaivideo", "openai"],
]);

// Use neutral initials for search engines that have no approved brand mark.
const imageSearchInitials = new Map([
  ["serper", "S"],
  ["tavily", "T"],
  ["brave", "B"],
  ["serpapi", "SA"],
]);

function normalize(value: string | undefined) {
  return value?.toLowerCase().replace(/[\s_-]+/g, "") ?? "";
}

export function resolveProviderLogoId(
  input: string | ProviderLogoHint,
  { inferFromModel, inferFromProtocol }: InferenceOptions = {},
): ProviderLogoId | null {
  const hint = typeof input === "string" ? { provider: input } : input;
  for (const value of [hint.providerId, hint.provider]) {
    const id = normalize(value);
    if (Object.hasOwn(staticMarks, id) || Object.hasOwn(gradients, id)) {
      return id as ProviderLogoId;
    }
    const alias = aliases.get(id);
    if (alias) return alias;
  }
  if (inferFromModel && hint.model) {
    const afterRoute = hint.model.slice(hint.model.lastIndexOf(":") + 1).trim();
    const names = afterRoute
      ? [
          afterRoute,
          afterRoute.split("/").at(-1) ?? "",
          afterRoute.split("/")[0] ?? "",
        ]
      : [hint.model.trim()];
    for (const name of names) {
      const match = modelPrefixes.find(([prefix]) => prefix.test(name));
      if (match) return match[1];
    }
  }
  return inferFromProtocol
    ? (protocolMarks.get(normalize(hint.protocol)) ?? null)
    : null;
}

export function ProviderLogo({
  className,
  fallback = "cpu",
  inferFromModel,
  inferFromProtocol,
  ...hint
}: ProviderLogoHint &
  InferenceOptions & {
    className?: string;
    fallback?: "cpu" | "initial" | null;
  }) {
  const uid = `provider-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const id = resolveProviderLogoId(hint, { inferFromModel, inferFromProtocol });
  const classes = cn("size-4 shrink-0", className);
  if (id) {
    const mark = Object.hasOwn(gradients, id)
      ? gradients[id as keyof typeof gradients](uid)
      : staticMarks[id as keyof typeof staticMarks];
    return cloneElement(mark, { className: classes, "data-provider-logo": id });
  }
  for (const value of [hint.providerId, hint.provider]) {
    const engine = normalize(value);
    const initials = imageSearchInitials.get(engine);
    if (initials) {
      return (
        <span
          aria-hidden="true"
          data-provider-logo={engine}
          className={cn(
            classes,
            "grid place-items-center rounded bg-muted text-[9px] font-semibold text-muted-foreground",
          )}
        >
          {initials}
        </span>
      );
    }
  }
  if (
    [
      hint.providerId,
      hint.provider,
      inferFromProtocol ? hint.protocol : undefined,
    ].some((value) => normalize(value) === "imagesearch")
  ) {
    return (
      <Image
        aria-hidden="true"
        data-provider-logo="imagesearch"
        className={classes}
      />
    );
  }
  if (fallback === null) return null;
  if (fallback === "initial") {
    const initial = (hint.providerId || hint.provider || hint.model)
      ?.trim()
      .slice(0, 1)
      .toUpperCase();
    if (initial) {
      return (
        <span
          aria-hidden="true"
          className={cn(
            classes,
            "grid place-items-center rounded bg-muted text-[10px] font-semibold",
          )}
        >
          {initial}
        </span>
      );
    }
  }
  return <Cpu aria-hidden="true" className={classes} />;
}
