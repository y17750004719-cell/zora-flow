"use client";
import type { ImageModelInfo } from "@/lib/server-api";
import {
  DefaultValue,
  DetailSection,
  PropertyList,
  RequiredLabel,
  UnknownCapabilities,
  declaredList,
  imageModeLabel,
  supportLabel,
} from "./model-detail-primitives";

export function ImageModelDetails({
  model,
  commonDefault,
}: { model: ImageModelInfo; commonDefault: boolean }) {
  const capabilities = model.imageCapabilities;

  return (
    <div className="divide-y divide-border/70">
      {!capabilities && <UnknownCapabilities />}
      <DetailSection title="生成能力">
        <PropertyList
          rows={[
            {
              label: "提示词",
              value: <RequiredLabel />,
            },
            {
              label: "生成模式",
              value:
                capabilities?.inputModes === undefined
                  ? "未声明"
                  : capabilities.inputModes.length
                    ? capabilities.inputModes.map(imageModeLabel).join(", ")
                    : "未声明模式",
            },
            ...(capabilities?.inputModes?.includes("image-to-image")
              ? [
                  {
                    label: "参考图",
                    value: (
                      <span className="flex flex-wrap items-center gap-2">
                        <span>图生图时必填</span>
                        <RequiredLabel />
                        {capabilities.maxInputImages !== undefined && (
                          <span className="text-muted-foreground">
                            最多 {capabilities.maxInputImages} 张
                          </span>
                        )}
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </DetailSection>

      <DetailSection title="输出规格">
        <PropertyList
          rows={[
            {
              label: "输出格式",
              value: declaredList(capabilities?.outputFormats),
            },
            ...(capabilities !== undefined
              ? [
                  {
                    label: "可选择输出格式",
                    value: supportLabel(capabilities.outputFormats.length > 1),
                  },
                ]
              : []),
            {
              label: "单次最多输出",
              value:
                capabilities?.maxOutputs !== undefined
                  ? `每次最多 ${capabilities.maxOutputs} 个`
                  : "未声明",
            },
          ]}
        />
      </DetailSection>

      <DetailSection title="参数选项">
        <PropertyList
          rows={[
            ...(capabilities?.layerDecomposition
              ? [{ label: "拆图层", value: supportLabel(true) }]
              : []),
            { label: "画质", value: declaredList(capabilities?.qualities) },
            {
              label: "分辨率",
              value: (
                <span>
                  {declaredList(capabilities?.resolutions)}
                  {commonDefault && capabilities?.defaultResolution && (
                    <DefaultValue>
                      默认：{capabilities.defaultResolution}
                    </DefaultValue>
                  )}
                </span>
              ),
            },
            {
              label: "画面比例",
              value: declaredList(capabilities?.aspectRatios),
            },
            {
              label: "思考等级",
              value: (
                <span>
                  {declaredList(capabilities?.thinkingLevels)}
                  {capabilities?.defaultThinkingLevel && (
                    <DefaultValue>
                      默认：{capabilities.defaultThinkingLevel}
                    </DefaultValue>
                  )}
                </span>
              ),
            },
            {
              label: "复杂度",
              value: declaredList(capabilities?.complexityLevels),
            },
            {
              label: "输入保真度",
              value: declaredList(capabilities?.inputFidelities),
            },
            ...(capabilities?.supportsCustomSize !== undefined
              ? [
                  {
                    label: "自定义尺寸",
                    value: supportLabel(capabilities.supportsCustomSize),
                  },
                ]
              : []),
            ...(capabilities?.svg && capabilities.outputFormats.includes("svg")
              ? [
                  {
                    label: "SVG",
                    value: supportLabel(true),
                  },
                ]
              : []),
            ...(capabilities?.svg
              ? [
                  {
                    label: "SVG 模式",
                    value: declaredList(
                      capabilities.svg.modes.map(imageModeLabel),
                    ),
                  },
                  {
                    label: "SVG 绘图模型",
                    value: (
                      <span className="flex flex-wrap items-center gap-2">
                        <span>{capabilities.svg.model ?? "未声明"}</span>
                        {capabilities.svg.modelRequired && <RequiredLabel />}
                      </span>
                    ),
                  },
                  {
                    label: "SVG 推理强度",
                    value: declaredList(capabilities.svg.reasoningEfforts),
                  },
                ]
              : []),
            ...(capabilities?.gif && capabilities.outputFormats.includes("gif")
              ? [
                  {
                    label: "GIF 动画",
                    value: (
                      <span className="flex flex-wrap items-center gap-2">
                        {supportLabel(true)}
                        {capabilities?.gif && (
                          <span>
                            {capabilities.gif.frameCountRange.join("–")} frames,
                            from {capabilities.gif.minFrameDurationMs} ms
                            {capabilities.gif.frameDurationStepMs
                              ? ` in ${capabilities.gif.frameDurationStepMs} ms steps`
                              : ""}
                          </span>
                        )}
                      </span>
                    ),
                  },
                ]
              : []),
            ...(capabilities?.gif
              ? [
                  {
                    label: "GIF 动画模式",
                    value: declaredList(
                      capabilities.gif.modes.map(imageModeLabel),
                    ),
                  },
                ]
              : []),
          ]}
        />
      </DetailSection>
    </div>
  );
}
