import type { ToolBlock } from "@zora/shared";
import { isToolFailure } from "./utils";

export function resolveSkillLoadInfo(block: ToolBlock) {
  let slug: string | undefined;
  if (block.toolName === "read_skill") {
    const path = block.input?.path ?? block.output?.path;
    if (path !== undefined && path !== "SKILL.md") return null;
    const value = block.input?.slug ?? block.output?.slug;
    if (typeof value === "string" && /^[a-zA-Z0-9._-]+$/.test(value))
      slug = value;
  } else if (block.toolName === "read_file" || block.toolName === "Read") {
    const path = block.input?.file_path ?? block.input?.path;
    if (typeof path === "string")
      slug =
        /^\/(?:workspace-skills|skills)\/([a-zA-Z0-9._-]+)\/SKILL\.md$/.exec(
          path,
        )?.[1];
  }
  if (!slug) return null;
  const summary = block.outputSummary ?? "";
  const content = block.output?.content;
  const hasContent = typeof content === "string" && content.trim().length > 0;
  const errorSummary =
    !summary.includes("\n") &&
    summary.length <= 240 &&
    /^(?:error:|not found|no such file|does not exist|permission denied|未找到|不存在|读取失败|无权)/i.test(
      summary.trim(),
    );
  const failed =
    isToolFailure({
      ...block,
      outputSummary:
        summary.includes("\n") ||
        (block.toolName === "read_skill" && hasContent)
          ? undefined
          : summary,
    }) ||
    Boolean(block.output?.error) ||
    (!(block.toolName === "read_skill" && hasContent) && errorSummary);
  return {
    slug,
    label:
      block.status !== "completed"
        ? `正在读取技能：${slug}`
        : failed
          ? `读取技能失败：${slug}`
          : block.toolName === "read_skill"
            ? hasContent
              ? `已加载技能：${slug}`
              : `技能读取结果待确认：${slug}`
            : block.output || block.outputSummary
              ? `已加载技能：${slug}`
              : `技能读取结果待确认：${slug}`,
  };
}
