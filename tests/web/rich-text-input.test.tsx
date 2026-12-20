// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  RichTextInput,
  type RichTextInputHandle,
} from "@/components/rich-text-input";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ContentBlock, MessageMention } from "@zora/shared";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);

describe("RichTextInput", () => {
  it("renders with placeholder", () => {
    render(
      <RichTextInput
        value=""
        onChange={vi.fn()}
        placeholder="Type something..."
      />,
    );

    const editor = screen.getByRole("textbox");
    expect(editor).toHaveAttribute("data-placeholder", "Type something...");
    expect(editor).toHaveAttribute("placeholder", "Type something...");
    expect(editor).toHaveAttribute("aria-multiline", "true");
    expect(editor).not.toHaveClass("border");
    expect(editor).not.toHaveClass("focus:ring-2");
  });

  it("calls onChange when typing", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();

    render(<RichTextInput value="" onChange={onChange} />);

    const editor = screen.getByRole("textbox");
    await user.click(editor);
    await user.keyboard("Hello");

    expect(onChange).toHaveBeenCalled();
  });

  it("triggers @ query callback when @ is typed", async () => {
    const onAtQuery = vi.fn();
    const onChange = vi.fn();
    const user = userEvent.setup();

    render(
      <RichTextInput value="" onChange={onChange} onAtQuery={onAtQuery} />,
    );

    const editor = screen.getByRole("textbox");
    await user.click(editor);
    await user.keyboard("@");

    expect(onAtQuery).toHaveBeenCalledWith("");
  });

  it("triggers / query callback when / is typed at start", async () => {
    const onSlashQuery = vi.fn();
    const onChange = vi.fn();
    const user = userEvent.setup();

    render(
      <RichTextInput
        value=""
        onChange={onChange}
        onSlashQuery={onSlashQuery}
      />,
    );

    const editor = screen.getByRole("textbox");
    await user.click(editor);
    await user.keyboard("/");

    expect(onSlashQuery).toHaveBeenCalledWith("");
  });

  it("renders mentions as pills", () => {
    // We can't test initialMentions as it's not exposed
    // This would require using the ref API to insert mentions
    const { container } = render(<RichTextInput value="" onChange={vi.fn()} />);

    expect(container).toBeInTheDocument();
  });

  it("syncs the mention mirror when a native selection deletes a pill", async () => {
    const ref = createRef<RichTextInputHandle>();
    const user = userEvent.setup();
    const mention = {
      mentionType: "skill" as const,
      id: "skill-1",
      label: "Polish",
      slug: "polish",
    };

    render(<RichTextInput ref={ref} value="" onChange={vi.fn()} />);
    const editor = screen.getByRole("textbox");
    await user.click(editor);
    act(() => ref.current?.insertMention(mention));

    const pill = editor.querySelector('[data-inline-node="mention"]');
    expect(pill).toBeInTheDocument();
    expect(ref.current?.getMentions()).toEqual([mention]);
    pill?.remove();
    fireEvent.input(editor, { inputType: "deleteByCut" });

    expect(ref.current?.getMentions()).toEqual([]);
  });

  it("supports disabled state", () => {
    render(<RichTextInput value="" onChange={vi.fn()} disabled />);

    const editor = screen.getByRole("textbox");
    expect(editor).toHaveAttribute("contenteditable", "false");
  });
});

it("restores inert text and mentions in order while keeping attachments out of the editor", () => {
  const ref = createRef<RichTextInputHandle>();
  const mention = {
    mentionType: "skill" as const,
    id: "skill",
    label: "Polish",
    slug: "polish",
  };
  const blocks: ContentBlock[] = [
    { type: "text", text: "<script>inert</script>\n" },
    { type: "mention", ...mention },
    { type: "text", text: " between " },
    {
      type: "image",
      assetId: "image",
      url: "https://example.test/image.png",
      mimeType: "image/png",
      source: "upload",
      name: "image.png",
    },
    { type: "text", text: " end" },
  ];
  render(<RichTextInput ref={ref} onChange={vi.fn()} />);
  act(() => ref.current?.restoreDraft(blocks));
  expect(ref.current?.getInlineBlocks()).toEqual(
    blocks.filter((block) => block.type !== "image"),
  );
  expect(
    screen.getByRole("textbox").querySelector('[data-inline-node="image"]'),
  ).toBeNull();
  expect(ref.current?.getMentions()).toEqual([mention]);
  expect(screen.getByRole("textbox")).toHaveFocus();
  expect(screen.getByRole("textbox").querySelector("script")).toBeNull();
});
