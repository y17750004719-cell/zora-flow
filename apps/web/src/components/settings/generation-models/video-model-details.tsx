"use client";
import type { VideoModelInfo } from "@/lib/server-api";
import {
  DefaultValue,
  DetailSection,
  PropertyList,
  RequiredLabel,
  UnknownCapabilities,
  declaredList,
  supportLabel,
} from "./model-detail-primitives";

export function VideoModelDetails({ model }: { model: VideoModelInfo }) {
  if (!model.capabilities && !model.limits) return <UnknownCapabilities />;
  const capabilities = model.capabilities;
  const limits = model.limits;

  return (
    <div className="divide-y divide-border/70">
      <DetailSection title="生成能力">
        <PropertyList
          rows={[
            { label: "提示词", value: <RequiredLabel /> },
            {
              label: "文生视频",
              value: supportLabel(capabilities?.textToVideo),
            },
            {
              label: "图生视频",
              value: (
                <span className="flex flex-wrap items-center gap-2">
                  {supportLabel(capabilities?.imageToVideo)}
                  {capabilities?.imageToVideo && (
                    <>
                      <span>此模式需要参考图</span>
                      <RequiredLabel />
                      {limits?.maxInputImages !== undefined && (
                        <span className="text-muted-foreground">
                          最多 {limits.maxInputImages}
                        </span>
                      )}
                    </>
                  )}
                </span>
              ),
            },
            {
              label: "视频编辑",
              value: (
                <span className="flex flex-wrap items-center gap-2">
                  {supportLabel(capabilities?.videoToVideo)}
                  {capabilities?.videoToVideo && (
                    <>
                      <span>此模式需要源视频</span>
                      <RequiredLabel />
                    </>
                  )}
                </span>
              ),
            },
            {
              label: "音频生成",
              value: supportLabel(capabilities?.audio),
            },
          ]}
        />
      </DetailSection>

      <DetailSection title="限制与配额">
        <PropertyList
          rows={[
            {
              label: "时长",
              value: limits ? (
                <span>
                  {limits.durationMode === "auto"
                    ? "自动"
                    : limits.allowedDurations?.length
                      ? `${limits.allowedDurations.join(", ")} 秒`
                      : limits.maxDuration !== undefined
                        ? `最多 ${limits.maxDuration} 秒`
                        : "未声明"}
                  {limits.defaultDuration !== undefined && (
                    <DefaultValue>
                      默认：{limits.defaultDuration} 秒
                    </DefaultValue>
                  )}
                </span>
              ) : (
                "未声明"
              ),
            },
            {
              label: "分辨率",
              value: limits ? (
                <span>
                  {declaredList(limits.allowedResolutions)}
                  {limits.maxResolution !== undefined && (
                    <DefaultValue>Maximum: {limits.maxResolution}</DefaultValue>
                  )}
                </span>
              ) : (
                "未声明"
              ),
            },
            {
              label: "画面比例",
              value: declaredList(limits?.allowedAspectRatios),
            },
            {
              label: "最多参考图",
              value:
                limits?.maxInputImages !== undefined
                  ? String(limits.maxInputImages)
                  : "未声明",
            },
          ]}
        />
      </DetailSection>
    </div>
  );
}
