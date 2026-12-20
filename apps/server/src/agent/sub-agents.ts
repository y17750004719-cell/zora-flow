import type { VideoGenerationPreference } from "@zora/shared";
import type { SubAgent } from "deepagents";

import type { AvailableVideoModel } from "../generation/providers/registry.js";
import { readonlyToolsMiddleware } from "./readonly-tools.js";
import {
  type SubmitVideoJobFn,
  createVideoGenerateTool,
} from "./tools/video-generate.js";

export function createVideoSubAgent(
  submitVideoJob?: SubmitVideoJobFn,
  preference?: VideoGenerationPreference,
  availableModels?: AvailableVideoModel[],
): SubAgent {
  return {
    name: "video_generate",
    description:
      "Generate a video based on a creative description. Video generation availability depends on provider configuration.",
    systemPrompt: `你是视频生成助手。用 generate_video 生成视频并返回结果，不查看或编辑画布，也不提供摆放坐标。

提示词写清主体动作、镜头运镜、光影与节奏。图生视频把确认的首帧放在 inputImages 第一张，并说明其余参考图的角色。视频编辑用 inputVideo，续改时保留原始素材与有效提示词，只改用户要求的部分。无法确定首帧等关键条件，且猜错会使整段视频作废时，先简短给出默认方案并确认。

${
  preference?.mode === "manual"
    ? "模型与参数已锁定，只传标题、提示词和参考素材。需要变更时请用户在「设置偏好」调整。"
    : "按本轮要求和参考素材从工具目录选择模型，只传该模型支持的时长、分辨率、画幅与音频参数。不编造模型或能力。"
}

返回 jobPending，或已返回 jobId 但等待超时时，说明视频仍在后台生成，完成后自动出现在画布，不重复提交。无法生成或生成失败时说明具体原因。`,
    tools: [
      createVideoGenerateTool({
        preference,
        ...(availableModels ? { availableModels } : {}),
        ...(submitVideoJob ? { submitVideoJob } : {}),
      }),
    ],
    middleware: [readonlyToolsMiddleware],
  };
}
