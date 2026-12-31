import { AssistantActivity } from "@/components/chat/assistant-activity";
import { NativeChatToolLine } from "@/components/chat/native-chat-tool-line";
import { resolveSkillLoadInfo } from "@/components/chat/skill-tool-helper";
import { VisualCheckSection } from "@/components/chat/visual-check-section";
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ToolBlock } from "@zora/shared";
import { afterEach, describe, expect, it } from "vitest";

afterEach(cleanup);
const base: ToolBlock = {
  type: "tool",
  toolName: "read_file",
  toolCallId: "a",
  status: "completed",
  input: { file_path: "/workspace-skills/font/SKILL.md" },
  output: { content: "instructions" },
};
describe("creative enhancements", () => {
  it("identifies only real skill reads and distinguishes failure", () => {
    expect(resolveSkillLoadInfo(base)?.label).toBe("已加载技能：font");
    expect(
      resolveSkillLoadInfo({ ...base, output: { error: "not found" } })?.label,
    ).toBe("读取技能失败：font");
    expect(
      resolveSkillLoadInfo({ ...base, toolName: "list_skills" }),
    ).toBeNull();
    expect(
      resolveSkillLoadInfo({
        ...base,
        toolName: "read_skill",
        input: { slug: "font", path: "notes.md" },
      }),
    ).toBeNull();
    expect(
      resolveSkillLoadInfo({
        ...base,
        input: { path: "/workspace-skills/font/other.md" },
      }),
    ).toBeNull();
  });
  it("renders a successful skill read as its own visible process row", () => {
    render(<AssistantActivity steps={[base]} running={false} />);
    expect(screen.getByText("已加载技能：font")).toBeTruthy();
    expect(screen.queryByText("instructions")).toBeNull();
  });
  it("reports actually viewed images without claiming visual acceptance", () => {
    render(
      <NativeChatToolLine
        block={{
          type: "tool",
          toolName: "view_images",
          toolCallId: "v",
          status: "completed",
          input: { imageRefs: ["one", "two"] },
          output: { images: [{ status: "viewed" }, { status: "error" }] },
        }}
      />,
    );
    expect(
      screen.getByRole("button", { name: "已查看参考图 · 1 张" }),
    ).toBeTruthy();
    expect(screen.queryByText(/检查通过|验收通过/)).toBeNull();
  });
  it("shows skipped and completed checks without leaking sensitive detail", () => {
    const view = render(
      <VisualCheckSection
        value={{ status: "skipped", skipReason: "timeout" }}
      />,
    );
    fireEvent.click(screen.getByText("视觉核验 · 待核对"));
    expect(screen.getByText("核对超时，请直接查看成图")).toBeTruthy();
    view.rerender(
      <VisualCheckSection
        value={{
          status: "completed",
          verdict: "minor_issues",
          objectiveIssues: ["Bearer secret /Users/name/private"],
          suggestedTweaks: ["调整光线"],
        }}
      />,
    );
    expect(screen.getByText("视觉核验 · 发现 1 项待关注")).toBeTruthy();
    expect(view.container.textContent).not.toContain("secret");
    expect(view.container.textContent).not.toContain("/Users/name");
  });
});

it("accepts skill documents containing error words and rejects actual errors", () => {
  const block = {
    ...base,
    toolName: "read_skill",
    input: { slug: "font" },
    output: { content: "规则：未找到时处理。\nError: a documented example" },
    outputSummary: "规则：未找到时处理。\nError: a documented example",
  };
  expect(resolveSkillLoadInfo(block)?.label).toBe("已加载技能：font");
  expect(
    resolveSkillLoadInfo({ ...block, output: { error: "not found" } })?.label,
  ).toBe("读取技能失败：font");
});

it("does not say zero issues were found", () => {
  render(
    <VisualCheckSection
      value={{
        status: "completed",
        verdict: "minor_issues",
        objectiveIssues: [],
      }}
    />,
  );
  expect(screen.getByText("视觉核验 · 待关注")).toBeTruthy();
});
