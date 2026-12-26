import type { ChatMessage } from "@zora/shared";

const opening = "<conversation_handoff_context>\n";
const closing = "\n</conversation_handoff_context>";

export function buildCompactHandoffSummary(
  messages: readonly ChatMessage[],
  options: {
    afterMessageId?: string;
    maxTurns?: number;
    maxChars?: number;
  } = {},
) {
  const marker = messages.findIndex(({ id }) => id === options.afterMessageId);
  const turns = Math.min(12, Math.max(0, options.maxTurns ?? 12));
  let remaining =
    Math.min(8000, options.maxChars ?? 8000) - opening.length - closing.length;
  if (!turns || remaining <= 0) return "";

  const lines: string[] = [];
  let userTurns = 0;
  for (
    let index = messages.length - 1;
    index > marker && remaining > 0;
    index--
  ) {
    const message = messages[index];
    if (!message) break;
    const assets = (message.contentBlocks ?? [])
      .flatMap<{ assetId?: string | undefined; title?: string | undefined }>(
        (block) => {
          if (block.type === "image")
            return [{ assetId: block.assetId, title: block.name }];
          return block.type === "tool" ? (block.artifacts ?? []) : [];
        },
      )
      .flatMap(({ assetId, title }) =>
        assetId ? [`Asset ${assetId}${title ? ` (${title})` : ""}`] : [],
      );
    const content = message.content
      .replace(/```(?:json)?\s*[\[{][\s\S]*?```/gi, "")
      .trim();
    if (content || assets.length) {
      const line = [`${message.role}:`, ...assets, content.slice(0, 1600)]
        .join(" ")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      lines.unshift(line.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, ""));
      remaining -= line.length + 1;
    }
    if (message.role === "user" && ++userTurns >= turns) break;
  }
  return lines.length ? opening + lines.join("\n") + closing : "";
}
