"use client";
import { redactMediaDetailText } from "@zora/shared";
import { ToolBlockView } from "./tool-block-view";
import {
  type MediaDeliveryEntry,
  isGenerationTool,
  isPendingMedia,
} from "./turn-timeline-model";
import { isToolFailure } from "./utils";
import { VisualCheckSection } from "./visual-check-section";

export function MediaDeliveryZone({
  deliveries,
  accessToken,
  suppressRunningShimmer = false,
}: {
  deliveries: MediaDeliveryEntry[];
  accessToken?: string | undefined;
  suppressRunningShimmer?: boolean;
}) {
  return (
    <div className="space-y-2">
      {deliveries.map(({ key, block, artifact }) => {
        const canceled =
          block.output?.jobStatus === "canceled" ||
          block.outputSummary === "已停止生成。";
        if (
          suppressRunningShimmer &&
          !artifact &&
          !canceled &&
          isGenerationTool(block) &&
          isPendingMedia(block)
        ) {
          return null;
        }
        const late = artifact && block.outputSummary?.includes("取消后到达");
        const unconfirmed =
          block.output?.jobStatus === "unconfirmed" ||
          ((block.toolName === "generate_image" ||
            block.toolName === "generate_video") &&
            block.status === "completed" &&
            block.output?.jobPending !== true &&
            !artifact &&
            !canceled &&
            !isToolFailure(block) &&
            block.output?.jobStatus !== "failed");
        return (
          <div key={key}>
            {canceled && (
              <p className="text-xs text-muted-foreground">
                {artifact ? "已取消 · 结果在取消后到达" : "已取消"}
              </p>
            )}
            {late && (
              <p className="text-xs text-muted-foreground">取消后到达</p>
            )}
            {unconfirmed && (
              <p className="text-xs text-muted-foreground">结果待确认</p>
            )}
            {artifact &&
              Boolean(block.output?.canvasInsertError) &&
              !artifact.canvasInsertError && (
                <p className="text-xs text-muted-foreground">
                  已生成，但未上画布：
                  {redactMediaDetailText(
                    String(block.output?.canvasInsertError),
                  ).replace(
                    /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
                    "[已隐藏]",
                  )}
                </p>
              )}
            {(!canceled || artifact) && (
              <ToolBlockView
                block={
                  artifact
                    ? {
                        ...block,
                        artifacts: [artifact],
                        ...(canceled || isPendingMedia(block)
                          ? { output: { ...block.output, jobPending: false } }
                          : {}),
                      }
                    : block
                }
                showSummary={false}
                {...(accessToken ? { accessToken } : {})}
              />
            )}
            {artifact && block.toolName === "generate_image" && (
              <VisualCheckSection value={block.output?.visualCheck} />
            )}
          </div>
        );
      })}
    </div>
  );
}
