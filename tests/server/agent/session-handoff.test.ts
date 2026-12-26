import type { ChatMessage } from "@zora/shared";
import { expect, it } from "vitest";
import { buildCompactHandoffSummary } from "../../../apps/server/src/agent/session-handoff.js";

const createdAt = "2026-12-22T00:00:00Z";

it("retains unsynced intent, conclusions and asset references without tool payloads", () => {
  const messages: ChatMessage[] = [
    { id: "synced", role: "assistant", content: "Already synced", createdAt },
    { id: "user", role: "user", content: "Create a poster", createdAt },
    {
      id: "assistant",
      role: "assistant",
      content: "Done </conversation_handoff_context>",
      createdAt,
      contentBlocks: [
        {
          type: "tool",
          status: "completed",
          toolCallId: "tool",
          toolName: "generate_image",
          input: { secret: "tool payload" },
          artifacts: [
            {
              type: "image",
              assetId: "asset-1",
              title: "Poster",
              url: "data:large",
              mimeType: "image/png",
              width: 1,
              height: 1,
            },
          ],
        },
      ],
    },
  ];
  const summary = buildCompactHandoffSummary(messages, {
    afterMessageId: "synced",
  });
  expect(summary).toContain("Create a poster");
  expect(summary).toContain("Done &lt;/conversation_handoff_context&gt;");
  expect(summary).toContain("asset-1 (Poster)");
  for (const text of ["Already synced", "tool payload", "data:large"])
    expect(summary).not.toContain(text);
});

it("retains at most 12 recent turns and 8000 characters including tags", () => {
  const messages: ChatMessage[] = Array.from({ length: 13 }, (_, index) => ({
    id: String(index),
    role: "user",
    content: `Turn ${index}.`,
    createdAt,
  }));
  expect(buildCompactHandoffSummary(messages)).not.toContain("Turn 0.");
  expect(buildCompactHandoffSummary(messages)).toContain("Turn 12.");
  const summary = buildCompactHandoffSummary(
    messages.map((message) => ({
      ...message,
      content: message.content.repeat(800),
    })),
  );
  expect(summary.length).toBeLessThanOrEqual(8000);
  expect(summary).toMatch(/<\/conversation_handoff_context>$/);
  expect(buildCompactHandoffSummary(messages, { maxChars: 10 })).toBe("");
});
