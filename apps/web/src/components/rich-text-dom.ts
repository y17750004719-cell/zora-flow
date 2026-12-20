import type { ContentBlock, MessageMention } from "@zora/shared";

export type DeletionSnapshot = {
  pill: HTMLElement;
  linePrefix: string;
  breaks: Set<Element>;
};

export const INLINE_NODE_SELECTOR = '[data-inline-node="mention"]';

export function createMentionNode(mention: MessageMention): HTMLSpanElement {
  const node = document.createElement("span");
  node.contentEditable = "false";
  node.tabIndex = 0;
  node.setAttribute("aria-label", mention.label);

  // Store complete mention data for undo/redo recovery
  node.dataset.mentionData = JSON.stringify(mention);

  // Keep individual fields for backward compatibility
  node.dataset.inlineNode = "mention";
  node.dataset.mentionId = mention.id;
  node.dataset.mentionType = mention.mentionType;
  node.className =
    mention.mentionType === "skill"
      ? "inline-flex h-[23px] items-center gap-1 rounded-md px-0.5 align-middle text-[13px] font-medium text-blue-600 cursor-default dark:text-blue-300"
      : "inline-flex h-[23px] items-center gap-1 rounded-full border border-border bg-card px-1.5 align-middle text-[13px] text-foreground cursor-default";

  if (mention.mentionType === "brand-kit-asset" && mention.fileUrl) {
    const image = document.createElement("img");
    image.src = mention.fileUrl;
    image.alt = "";
    image.draggable = false;
    image.className = "h-5 w-5 shrink-0 rounded object-cover";
    node.appendChild(image);
    node.dataset.inlinePreviewSrc = mention.fileUrl;
    node.dataset.inlinePreviewLabel = mention.label;
  } else if (mention.mentionType === "skill") {
    node.appendChild(createSkillIcon());
  }

  const label = document.createElement("span");
  label.dataset.inlineLabel = "true";
  label.textContent = mention.label;
  label.className = "max-w-[130px] truncate leading-none";
  node.appendChild(label);
  return node;
}

function createSkillIcon(): SVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "h-4 w-4 shrink-0");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linejoin", "round");
  for (const d of ["m12 3 8 5v8l-8 5-8-5V8l8-5Z", "m4 8 8 5 8-5", "M12 13v8"]) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

export function appendBlocks(
  node: Node,
  blocks: ContentBlock[],
  mentions: MessageMention[],
) {
  if (node.nodeType === Node.TEXT_NODE) {
    if (node.textContent) blocks.push({ type: "text", text: node.textContent });
    return;
  }
  if (!(node instanceof HTMLElement)) return;
  const inlineType = node.dataset.inlineNode;
  if (inlineType === "mention") {
    const mention = mentions.find(
      (item) =>
        item.id === node.dataset.mentionId &&
        item.mentionType === node.dataset.mentionType,
    );
    if (mention) blocks.push({ type: "mention", ...mention });
    return;
  }
  if (node.tagName === "BR") {
    blocks.push({ type: "text", text: "\n" });
    return;
  }
  const isBlock = node.tagName === "DIV" || node.tagName === "P";
  const previous = blocks.at(-1);
  if (
    isBlock &&
    previous &&
    !(previous.type === "text" && previous.text.endsWith("\n"))
  )
    blocks.push({ type: "text", text: "\n" });
  for (const child of Array.from(node.childNodes))
    appendBlocks(child, blocks, mentions);
  const last = blocks.at(-1);
  if (
    isBlock &&
    node.nextSibling &&
    !(last?.type === "text" && last.text.endsWith("\n"))
  )
    blocks.push({ type: "text", text: "\n" });
}

export function readPlainText(root: Node, inlineSeparator = ""): string {
  let text = "";
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent ?? "";
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.matches(INLINE_NODE_SELECTOR)) {
      text += inlineSeparator;
      return;
    }
    if (node.tagName === "BR") {
      text += "\n";
      return;
    }
    const isBlock = node.tagName === "DIV" || node.tagName === "P";
    if (isBlock && text && !text.endsWith("\n")) text += "\n";
    for (const child of Array.from(node.childNodes)) visit(child);
    if (isBlock && node.nextSibling && !text.endsWith("\n")) text += "\n";
  };
  for (const node of Array.from(root.childNodes)) visit(node);
  return text;
}

export function triggerBeforeCaret(
  root: HTMLDivElement | null,
  caret: Range,
  trigger: "@" | "/",
) {
  if (!root || !caret.collapsed || !root.contains(caret.startContainer))
    return null;
  const container =
    caret.startContainer instanceof HTMLElement
      ? caret.startContainer
      : caret.startContainer.parentElement;
  if (container?.closest(INLINE_NODE_SELECTOR)) return null;
  const prefix = document.createRange();
  prefix.selectNodeContents(root);
  prefix.setEnd(caret.startContainer, caret.startOffset);
  const text = readPlainText(prefix.cloneContents(), "\ufffc");
  const escaped = trigger === "@" ? "@" : "/";
  const match = text.match(
    new RegExp(`(?:^|[\\s\\ufffc])${escaped}([^\\s@/\\ufffc]*)$`),
  );
  if (!match) return null;
  const query = match[1] ?? "";
  let remaining = query.length + 1;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (
      !node.parentElement?.closest(INLINE_NODE_SELECTOR) &&
      prefix.intersectsNode(node)
    )
      nodes.push(node);
  }
  for (const node of nodes.reverse()) {
    const length =
      node === caret.startContainer ? caret.startOffset : node.length;
    if (remaining <= length) {
      const range = caret.cloneRange();
      range.setStart(node, length - remaining);
      return { query, range };
    }
    remaining -= length;
  }
  return null;
}

export function deleteTriggerBeforeCaret(
  root: HTMLDivElement | null,
  range: Range,
  trigger: "@" | "/",
): boolean {
  const match = triggerBeforeCaret(root, range, trigger);
  if (!match) return false;
  range.setStart(match.range.startContainer, match.range.startOffset);
  range.deleteContents();
  range.collapse(true);
  return true;
}

export function snapshotDeletion(
  root: HTMLDivElement,
): DeletionSnapshot | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  for (const pill of Array.from(
    root.querySelectorAll<HTMLElement>(INLINE_NODE_SELECTOR),
  )) {
    const prefix = document.createRange();
    prefix.selectNodeContents(root);
    prefix.setEndBefore(pill);
    if (range.compareBoundaryPoints(Range.END_TO_END, prefix) > 0) continue;
    const text = readPlainText(prefix.cloneContents(), "\ufffc");
    const lineStart =
      Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\ufffc")) + 1;
    if (lineStart === text.length) return null;
    return {
      pill,
      linePrefix: text.slice(0, lineStart),
      breaks: new Set(root.querySelectorAll("br, div, p")),
    };
  }
  return null;
}

export function removeDeletionPlaceholder(
  root: HTMLDivElement | null,
  before: DeletionSnapshot | null,
) {
  if (!root || !before || !root.contains(before.pill)) return;
  const prefix = document.createRange();
  prefix.selectNodeContents(root);
  prefix.setEndBefore(before.pill);
  const fragment = prefix.cloneContents();
  const text = readPlainText(fragment, "\ufffc");
  if (
    !text.startsWith(before.linePrefix) ||
    !/^\n+$/.test(text.slice(before.linePrefix.length))
  )
    return;
  const originals = Array.from(root.querySelectorAll("br, div, p")).filter(
    (node) => prefix.intersectsNode(node),
  );
  const clones = Array.from(fragment.querySelectorAll("br, div, p"));
  if (originals.length !== clones.length) return;
  const added = originals.filter((node) => !before.breaks.has(node));
  for (let i = clones.length - 1; i >= 0; i--) {
    const original = originals[i];
    const clone = clones[i];
    if (original && clone && !before.breaks.has(original)) unwrapBreak(clone);
  }
  if (!added.length || readPlainText(fragment, "\ufffc") !== before.linePrefix)
    return;
  for (const node of added.reverse()) unwrapBreak(node);
  if (root.contains(document.activeElement)) {
    const range = document.createRange();
    range.setStartBefore(before.pill);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
}

function unwrapBreak(node: Element) {
  if (node.tagName === "BR") node.remove();
  else node.replaceWith(...Array.from(node.childNodes));
}

export function previousAtomicSibling(range: Range): HTMLElement | null {
  let node: Node | null = range.startContainer;
  if (node.nodeType === Node.TEXT_NODE && range.startOffset > 0) {
    if ((node.textContent?.slice(0, range.startOffset) ?? "").trim() !== "")
      return null;
    node = node.previousSibling;
  } else if (node.nodeType === Node.TEXT_NODE) node = node.previousSibling;
  else if (node.nodeType === Node.ELEMENT_NODE)
    node = node.childNodes[range.startOffset - 1] ?? null;
  while (
    node &&
    node.nodeType === Node.TEXT_NODE &&
    !(node.textContent ?? "").trim()
  )
    node = node.previousSibling;
  return node instanceof HTMLElement && node.matches(INLINE_NODE_SELECTOR)
    ? node
    : null;
}

export function trailingAtomicSibling(
  root: HTMLDivElement | null,
): HTMLElement | null {
  if (!root) return null;
  let node: Node | null = root.lastChild;
  while (
    node &&
    node.nodeType === Node.TEXT_NODE &&
    !(node.textContent ?? "").trim()
  )
    node = node.previousSibling;
  return node instanceof HTMLElement && node.matches(INLINE_NODE_SELECTOR)
    ? node
    : null;
}

export function isRangeAtEnd(
  range: Range,
  root: HTMLDivElement | null,
): boolean {
  if (!root || !root.contains(range.endContainer)) return false;
  const end = document.createRange();
  end.selectNodeContents(root);
  end.collapse(false);
  if (!range.collapsed) return false;
  const tail = document.createRange();
  tail.setStart(range.endContainer, range.endOffset);
  tail.setEnd(end.endContainer, end.endOffset);
  return readPlainText(tail.cloneContents(), "\ufffc").trim() === "";
}

export function findMentionNode(
  root: HTMLDivElement | null,
  id: string,
): HTMLElement | null {
  return root
    ? (Array.from(
        root.querySelectorAll<HTMLElement>('[data-inline-node="mention"]'),
      ).find((node) => node.dataset.mentionId === id) ?? null)
    : null;
}

/**
 * Extract MessageMention from a DOM node
 * Used to reconstruct mention data after undo/redo operations
 *
 * @param node - DOM element with data-inline-node="mention"
 * @returns MessageMention object or null if extraction fails
 */
export function extractMentionFromNode(
  node: HTMLElement,
): MessageMention | null {
  try {
    return node.dataset.mentionData
      ? (JSON.parse(node.dataset.mentionData) as MessageMention)
      : null;
  } catch (error) {
    console.error("Failed to extract mention from node:", error, node);
    return null;
  }
}
