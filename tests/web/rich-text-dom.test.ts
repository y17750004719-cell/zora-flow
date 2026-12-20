import {
  createMentionNode,
  deleteTriggerBeforeCaret,
  extractMentionFromNode,
  findMentionNode,
  isRangeAtEnd,
  previousAtomicSibling,
  readPlainText,
  trailingAtomicSibling,
  triggerBeforeCaret,
} from "@/components/rich-text-dom";
import type { MessageMention } from "@zora/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("rich-text-dom", () => {
  describe("createMentionNode", () => {
    it("should create mention node with correct attributes", () => {
      const mention: MessageMention = {
        id: "test-1",
        label: "Test User",
        mentionType: "brand-kit-asset",
        assetType: "image",
      };

      const node = createMentionNode(mention);

      expect(node.dataset.inlineNode).toBe("mention");
      expect(node.dataset.mentionId).toBe("test-1");
      expect(node.dataset.mentionType).toBe("brand-kit-asset");
      expect(node.dataset.mentionData).toBe(JSON.stringify(mention));
      expect(node.textContent).toContain("Test User");
      expect(node.contentEditable).toBe("false");
    });

    it("should create skill mention with icon", () => {
      const mention: MessageMention = {
        id: "skill-1",
        label: "Generate Image",
        mentionType: "skill",
        slug: "generate-image",
      };

      const node = createMentionNode(mention);

      expect(node.dataset.mentionType).toBe("skill");
      expect(node.dataset.mentionData).toBe(JSON.stringify(mention));
      expect(node.querySelector("svg")).toBeTruthy();
    });

    it("should create brand-kit mention with preview", () => {
      const mention: MessageMention = {
        id: "brand-1",
        label: "Logo",
        mentionType: "brand-kit-asset",
        assetType: "logo",
        fileUrl: "https://example.com/logo.png",
      };

      const node = createMentionNode(mention);

      expect(node.dataset.mentionType).toBe("brand-kit-asset");
      expect(node.dataset.inlinePreviewSrc).toBe(
        "https://example.com/logo.png",
      );
      expect(node.querySelector("img")).toBeTruthy();
    });
  });

  describe("extractMentionFromNode", () => {
    it("should extract mention from node with full data", () => {
      const original: MessageMention = {
        id: "test-1",
        label: "Test",
        mentionType: "brand-kit-asset",
        assetType: "image",
        fileUrl: "https://example.com/image.png",
      };

      const node = createMentionNode(original);
      const extracted = extractMentionFromNode(node);

      expect(extracted).toEqual(original);
    });

    it("should extract skill mention with slug", () => {
      const original: MessageMention = {
        id: "skill-1",
        label: "Generate",
        mentionType: "skill",
        slug: "generate-image",
      };

      const node = createMentionNode(original);
      const extracted = extractMentionFromNode(node);

      expect(extracted).toEqual(original);
    });

    it("ignores incomplete mentions without mentionData", () => {
      const node = document.createElement("span");
      node.dataset.inlineNode = "mention";
      node.dataset.mentionId = "legacy-1";
      node.dataset.mentionType = "skill";

      const label = document.createElement("span");
      label.dataset.inlineLabel = "true";
      label.textContent = "Legacy Skill";
      node.appendChild(label);

      const extracted = extractMentionFromNode(node);

      expect(extracted).toBeNull();
    });

    it("should return null for invalid nodes", () => {
      const node = document.createElement("span");
      expect(extractMentionFromNode(node)).toBeNull();
    });

    it("should return null for node without mentionId", () => {
      const node = document.createElement("span");
      node.dataset.inlineNode = "mention";
      node.dataset.mentionType = "skill";
      expect(extractMentionFromNode(node)).toBeNull();
    });
  });

  describe("readPlainText", () => {
    it("should read plain text from text nodes", () => {
      const div = document.createElement("div");
      div.textContent = "Hello World";

      expect(readPlainText(div)).toBe("Hello World");
    });

    it("should skip inline nodes with separator", () => {
      const div = document.createElement("div");
      div.appendChild(document.createTextNode("Hello "));

      const mention = document.createElement("span");
      mention.dataset.inlineNode = "mention";
      mention.textContent = "@user";
      div.appendChild(mention);

      div.appendChild(document.createTextNode(" World"));

      expect(readPlainText(div, "")).toBe("Hello  World");
      expect(readPlainText(div, " ")).toBe("Hello   World");
    });

    it("should handle BR tags as newlines", () => {
      const div = document.createElement("div");
      div.appendChild(document.createTextNode("Line 1"));
      div.appendChild(document.createElement("br"));
      div.appendChild(document.createTextNode("Line 2"));

      expect(readPlainText(div)).toBe("Line 1\nLine 2");
    });

    it("should handle nested DIVs as block elements", () => {
      const root = document.createElement("div");
      const div1 = document.createElement("div");
      div1.textContent = "Paragraph 1";
      const div2 = document.createElement("div");
      div2.textContent = "Paragraph 2";

      root.appendChild(div1);
      root.appendChild(div2);

      const text = readPlainText(root);
      expect(text).toContain("Paragraph 1");
      expect(text).toContain("Paragraph 2");
    });
  });

  describe("triggerBeforeCaret", () => {
    let root: HTMLDivElement;

    beforeEach(() => {
      root = document.createElement("div");
      root.contentEditable = "true";
      document.body.appendChild(root);
    });

    afterEach(() => {
      document.body.removeChild(root);
    });

    it("should detect @ trigger with query", () => {
      root.textContent = "Hello @john";

      const range = document.createRange();
      const textNode = root.firstChild as Text;
      range.setStart(textNode, 11); // after "john"
      range.collapse(true);

      const result = triggerBeforeCaret(root, range, "@");

      expect(result).toBeTruthy();
      expect(result?.query).toBe("john");
    });

    it("should detect @ at line start", () => {
      root.textContent = "@query";

      const range = document.createRange();
      const textNode = root.firstChild as Text;
      range.setStart(textNode, 6);
      range.collapse(true);

      const result = triggerBeforeCaret(root, range, "@");

      expect(result).toBeTruthy();
      expect(result?.query).toBe("query");
    });

    it("should not detect @ in middle of word", () => {
      root.textContent = "email@example.com";

      const range = document.createRange();
      const textNode = root.firstChild as Text;
      range.setStart(textNode, 17);
      range.collapse(true);

      const result = triggerBeforeCaret(root, range, "@");

      expect(result).toBeNull();
    });

    it("should detect / trigger", () => {
      root.textContent = "/command";

      const range = document.createRange();
      const textNode = root.firstChild as Text;
      range.setStart(textNode, 8);
      range.collapse(true);

      const result = triggerBeforeCaret(root, range, "/");

      expect(result).toBeTruthy();
      expect(result?.query).toBe("command");
    });

    it("should return null for empty query after trigger", () => {
      root.textContent = "@";

      const range = document.createRange();
      const textNode = root.firstChild as Text;
      range.setStart(textNode, 1);
      range.collapse(true);

      const result = triggerBeforeCaret(root, range, "@");

      expect(result).toBeTruthy();
      expect(result?.query).toBe("");
    });
  });

  describe("deleteTriggerBeforeCaret", () => {
    let root: HTMLDivElement;

    beforeEach(() => {
      root = document.createElement("div");
      root.contentEditable = "true";
      document.body.appendChild(root);
    });

    afterEach(() => {
      document.body.removeChild(root);
    });

    it("should delete @ trigger and query", () => {
      root.textContent = "Hello @john";

      const range = document.createRange();
      const textNode = root.firstChild as Text;
      range.setStart(textNode, 11);
      range.collapse(true);

      const deleted = deleteTriggerBeforeCaret(root, range, "@");

      expect(deleted).toBe(true);
      expect(root.textContent).toBe("Hello ");
    });

    it("should return false if no trigger found", () => {
      root.textContent = "Hello world";

      const range = document.createRange();
      const textNode = root.firstChild as Text;
      range.setStart(textNode, 11);
      range.collapse(true);

      const deleted = deleteTriggerBeforeCaret(root, range, "@");

      expect(deleted).toBe(false);
      expect(root.textContent).toBe("Hello world");
    });
  });

  describe("findMentionNode", () => {
    it("should find mention by id", () => {
      const root = document.createElement("div");
      const mention1 = createMentionNode({
        id: "a",
        label: "A",
        mentionType: "skill",
        slug: "a",
      });
      const mention2 = createMentionNode({
        id: "b",
        label: "B",
        mentionType: "skill",
        slug: "b",
      });

      root.appendChild(mention1);
      root.appendChild(document.createTextNode(" "));
      root.appendChild(mention2);

      expect(findMentionNode(root, "a")).toBe(mention1);
      expect(findMentionNode(root, "b")).toBe(mention2);
      expect(findMentionNode(root, "c")).toBeNull();
    });

    it("should return null for empty root", () => {
      expect(findMentionNode(null, "a")).toBeNull();
    });
  });

  describe("previousAtomicSibling", () => {
    it("should find previous inline node", () => {
      const root = document.createElement("div");
      const mention = createMentionNode({
        id: "1",
        label: "Test",
        mentionType: "skill",
        slug: "test",
      });
      const text = document.createTextNode(" cursor here");

      root.appendChild(mention);
      root.appendChild(text);

      const range = document.createRange();
      range.setStart(text, 1);
      range.collapse(true);

      expect(previousAtomicSibling(range)).toBe(mention);
    });

    it("should return null if text before cursor", () => {
      const root = document.createElement("div");
      const text = document.createTextNode("hello cursor");
      root.appendChild(text);

      const range = document.createRange();
      range.setStart(text, 6);
      range.collapse(true);

      expect(previousAtomicSibling(range)).toBeNull();
    });

    it("should skip whitespace text nodes", () => {
      const root = document.createElement("div");
      const mention = createMentionNode({
        id: "1",
        label: "Test",
        mentionType: "skill",
        slug: "test",
      });
      const whitespace = document.createTextNode("   ");
      const text = document.createTextNode("cursor");

      root.appendChild(mention);
      root.appendChild(whitespace);
      root.appendChild(text);

      const range = document.createRange();
      range.setStart(text, 0);
      range.collapse(true);

      expect(previousAtomicSibling(range)).toBe(mention);
    });
  });

  describe("trailingAtomicSibling", () => {
    it("should find last inline node", () => {
      const root = document.createElement("div");
      const mention = createMentionNode({
        id: "1",
        label: "Test",
        mentionType: "skill",
        slug: "test",
      });

      root.appendChild(document.createTextNode("text "));
      root.appendChild(mention);

      expect(trailingAtomicSibling(root)).toBe(mention);
    });

    it("should skip trailing whitespace", () => {
      const root = document.createElement("div");
      const mention = createMentionNode({
        id: "1",
        label: "Test",
        mentionType: "skill",
        slug: "test",
      });

      root.appendChild(mention);
      root.appendChild(document.createTextNode("   "));

      expect(trailingAtomicSibling(root)).toBe(mention);
    });

    it("should return null if no inline nodes", () => {
      const root = document.createElement("div");
      root.textContent = "just text";

      expect(trailingAtomicSibling(root)).toBeNull();
    });
  });

  describe("isRangeAtEnd", () => {
    it("should return true if range is at end", () => {
      const root = document.createElement("div");
      root.textContent = "Hello";

      const range = document.createRange();
      const textNode = root.firstChild as Text;
      range.setStart(textNode, 5);
      range.collapse(true);

      expect(isRangeAtEnd(range, root)).toBe(true);
    });

    it("should return false if range is not at end", () => {
      const root = document.createElement("div");
      root.textContent = "Hello";

      const range = document.createRange();
      const textNode = root.firstChild as Text;
      range.setStart(textNode, 3);
      range.collapse(true);

      expect(isRangeAtEnd(range, root)).toBe(false);
    });
  });
});
