// use-inline-blocks.ts - Serialize inline blocks

import type { ContentBlock, MessageMention } from "@zora/shared";
import { appendBlocks } from "../components/rich-text-dom";

/** Serialize the editor's actual child order; arrays must never be concatenated. */
export function serializeInlineBlocks(
  root: HTMLDivElement | null,
  mentions: readonly MessageMention[],
): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  if (root) {
    for (const node of Array.from(root.childNodes)) {
      appendBlocks(node, blocks, [...mentions]);
    }
  }
  return blocks;
}
