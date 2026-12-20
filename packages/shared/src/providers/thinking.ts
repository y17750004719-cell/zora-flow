import type {
  ChatModelThinkingCapability,
  ThinkingControlMode,
  ThinkingEffort,
} from "@zora/addon-sdk";
import { z } from "zod";

export type {
  ChatModelThinkingCapability,
  ThinkingControlMode,
  ThinkingEffort,
} from "@zora/addon-sdk";

export const thinkingEffortSchema = z.enum([
  "default",
  "off",
  "on",
  "low",
  "medium",
  "high",
  "xhigh",
]);
export const thinkingControlModeSchema = z.enum(["none", "toggle", "levels"]);
export const chatModelThinkingCapabilitySchema = z.object({
  supported: z.boolean(),
  mode: thinkingControlModeSchema,
  efforts: z.array(thinkingEffortSchema).readonly(),
  defaultEffort: z.literal("default"),
});

const noThinking: ChatModelThinkingCapability = {
  supported: false,
  mode: "none",
  efforts: [],
  defaultEffort: "default",
};
const levels = ["low", "medium", "high"] as const;
const fullLevels = ["off", ...levels, "xhigh"] as const;
const toggle = ["off", "on"] as const;
type ThinkingRule = NonNullable<
  Parameters<typeof resolveChatModelThinkingCapability>[0]["rule"]
>;

function capability(
  efforts: readonly ThinkingEffort[],
  mode?: ThinkingControlMode,
): ChatModelThinkingCapability {
  const enabled = efforts.filter((effort) => effort !== "default");
  if (!enabled.length || mode === "none") return noThinking;
  return {
    supported: true,
    mode:
      mode ??
      (enabled.every((effort) => effort === "off" || effort === "on")
        ? "toggle"
        : "levels"),
    efforts: [...new Set<ThinkingEffort>(["default", ...enabled])],
    defaultEffort: "default",
  };
}

function geminiFamily(model: string) {
  if (/^gemini-2\.5-(?:pro|flash)(?:-|$)/.test(model)) return "budget";
  if (
    /^gemini-[34](?:\.\d+)?-(?:pro|flash|carbon|argon|hydrogen|neon)(?:-|$)/.test(
      model,
    )
  )
    return "level";
}

function modelName(model: string) {
  return model.trim().toLowerCase().split("/").at(-1) ?? "";
}

export function resolveChatModelThinkingCapability(input: {
  protocol: string;
  model: string;
  baseModel?: string | undefined;
  rule?:
    | {
        baseModel?: string | undefined;
        supportsThinking?: boolean | undefined;
        thinkingMode?: ThinkingControlMode | undefined;
        thinkingEfforts?: readonly ThinkingEffort[] | undefined;
      }
    | undefined;
  discoveredThinking?: boolean | undefined;
  pluginCapability?: ChatModelThinkingCapability | undefined;
}): ChatModelThinkingCapability {
  const { protocol, rule, pluginCapability, discoveredThinking } = input;
  if (rule?.supportsThinking === false || rule?.thinkingMode === "none")
    return noThinking;
  const model = modelName(input.baseModel ?? rule?.baseModel ?? input.model);
  const gemini = ["gemini", "google", "vertex"].includes(protocol);
  const openAICompatible = [
    "responses",
    "openai-image",
    "chat-completions",
  ].includes(protocol);
  if (
    openAICompatible &&
    (/^gpt-(?:4|3\.5)/.test(model) ||
      (/^gpt-[5-9]/.test(model) && /-chat(?:-|$)/.test(model)) ||
      /^o1-(?:mini|preview)(?:-|$)/.test(model))
  )
    return noThinking;
  if (rule?.thinkingEfforts)
    return capability(
      thinkingEffortSchema.options.filter(
        (effort) =>
          (!gemini || effort !== "xhigh") &&
          rule.thinkingEfforts?.includes(effort),
      ),
      rule.thinkingMode,
    );
  if (pluginCapability) {
    return pluginCapability.supported
      ? capability(pluginCapability.efforts, pluginCapability.mode)
      : noThinking;
  }
  if (discoveredThinking === false && rule?.supportsThinking !== true)
    return noThinking;

  if (gemini) {
    const family = geminiFamily(model);
    if (family) {
      const canTurnOff = /^gemini-(?:2\.5|3|3\.1|3\.5|3\.6)-flash(?:-|$)/.test(
        model,
      );
      if (/^gemini-3-pro(?:-|$)/.test(model))
        return capability(["low", "high"]);
      return capability(canTurnOff ? ["off", ...levels] : levels);
    }
    return noThinking;
  }

  if (rule?.thinkingMode === "toggle" || protocol === "toggle")
    return capability(toggle);
  if (!openAICompatible) return noThinking;
  if (/^deepseek-(?:v4|(?:chat|reasoner|flash)(?:[.-]|$))/.test(model))
    return capability(fullLevels);
  if (/^claude-(?:3[.-]7(?:-|$)|(?:(?:opus|sonnet|haiku)-)?4)/.test(model))
    return capability(["off", ...levels]);
  if (/^o[134](?:-|$)/.test(model)) return capability(levels);
  if (/^gpt-(?:5\.[234](?:-|$)|[6-9])/.test(model)) {
    if (/-pro(?:-|$)/.test(model))
      return capability(["medium", "high", "xhigh"]);
    if (/-codex(?:-|$)/.test(model)) return capability([...levels, "xhigh"]);
    return capability(fullLevels);
  }
  if (/^gpt-5\.1(?:-|$)/.test(model)) return capability(["off", ...levels]);
  if (/^gpt-5-pro(?:-|$)/.test(model)) return capability(["high"]);
  if (
    /^gpt-5(?:-|$)/.test(model) ||
    rule?.supportsThinking ||
    discoveredThinking
  )
    return capability(levels);
  return noThinking;
}

const thinkingLevels = { low: "LOW", medium: "MEDIUM", high: "HIGH" } as const;
const thinkingBudgets = { low: 1024, medium: 8192, high: 24576 } as const;

export function getGeminiThinkingConfig(
  model: string,
  supportsThinking?: boolean,
  effort?: ThinkingEffort,
  rule?: ThinkingRule,
):
  | {
      includeThoughts: boolean;
      thinkingLevel?: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH";
      thinkingBudget?: number;
    }
  | undefined {
  if (
    supportsThinking === false ||
    rule?.supportsThinking === false ||
    rule?.thinkingMode === "none"
  )
    return undefined;
  const native = modelName(rule?.baseModel ?? model);
  const family = geminiFamily(native);
  const allowed = resolveChatModelThinkingCapability({
    protocol: "gemini",
    model,
    rule,
  });
  const baseline =
    family === "budget"
      ? { includeThoughts: true, thinkingBudget: -1 }
      : family ||
          supportsThinking ||
          rule?.supportsThinking ||
          allowed.supported
        ? { includeThoughts: true }
        : undefined;
  if (!effort || effort === "default" || effort === "on") return baseline;
  if (!allowed.efforts.includes(effort)) return baseline;
  if (effort === "off")
    return family === "budget"
      ? { includeThoughts: false, thinkingBudget: 0 }
      : { includeThoughts: false, thinkingLevel: "MINIMAL" };
  if (effort === "xhigh") return baseline;
  return family === "budget"
    ? { includeThoughts: true, thinkingBudget: thinkingBudgets[effort] }
    : { includeThoughts: true, thinkingLevel: thinkingLevels[effort] };
}
