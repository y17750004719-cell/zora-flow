import { redactMediaDetailText } from "@zora/shared";
import { tool } from "langchain";
import { z } from "zod";

const clean = (text: string) =>
  redactMediaDetailText(text).replace(
    /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
    "[已隐藏]",
  );

export function createSuggestNextStepsTool() {
  return tool(
    async ({ suggestions }) => ({
      ok: true,
      suggestions: suggestions.map((suggestion, index) => ({
        ...suggestion,
        id: `sug-${index + 1}`,
        label: clean(suggestion.label),
        prompt: clean(suggestion.prompt),
      })),
    }),
    {
      name: "suggest_next_steps",
      description:
        "Provide up to three optional follow-up drafts for a delivered creative work.",
      schema: z.object({
        suggestions: z
          .array(
            z.object({
              label: z.string().trim().min(2).max(48),
              prompt: z.string().trim().min(4).max(400),
              targetAssetId: z.string().min(1).max(128).optional(),
            }),
          )
          .min(1)
          .max(3),
      }),
    },
  );
}
