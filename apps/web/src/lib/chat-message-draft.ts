import type { ContentBlock, DraftMessage } from "@zora/shared";

export function buildChatDraft(
  text: string,
  inlineBlocks: ContentBlock[],
  attachments?: DraftMessage["attachments"],
): DraftMessage {
  const images = attachments
    ? attachments.map((image) => ({ type: "image" as const, ...image }))
    : inlineBlocks.filter((block) => block.type === "image");
  const editorBlocks = inlineBlocks.filter((block) => block.type !== "image");
  const contentBlocks: ContentBlock[] = [
    ...images,
    ...(editorBlocks.length
      ? editorBlocks
      : text
        ? [{ type: "text" as const, text }]
        : []),
  ];
  return {
    text:
      editorBlocks
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("")
        .trim() || text.trim(),
    contentBlocks,
    attachments: images.map(({ type: _type, name, source, ...image }) => ({
      ...image,
      source: source === "generated" ? "canvas-ref" : source,
      ...(name ? { name } : {}),
    })),
    mentions: editorBlocks.flatMap((block) => {
      if (block.type !== "mention") return [];
      const { type: _type, ...mention } = block;
      return [mention];
    }),
  };
}
