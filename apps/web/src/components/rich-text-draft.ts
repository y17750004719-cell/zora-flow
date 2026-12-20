import type { ContentBlock, MessageMention } from "@zora/shared";
import { createMentionNode } from "./rich-text-dom";

/** Rebuild with DOM factories so text stays inert and inline order is preserved. */
export function restoreInlineBlocks(
  root: HTMLDivElement,
  blocks: ContentBlock[],
) {
  const mentions: MessageMention[] = [];
  const fragment = document.createDocumentFragment();
  for (const block of blocks) {
    if (block.type === "text")
      fragment.append(document.createTextNode(block.text));
    if (block.type === "mention") {
      const { type: _type, ...mention } = block;
      mentions.push(mention);
      fragment.append(createMentionNode(mention));
    }
  }
  root.replaceChildren(fragment);
  return mentions;
}
