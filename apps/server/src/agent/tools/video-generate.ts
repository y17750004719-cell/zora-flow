import { tool } from "langchain";
import { z } from "zod";

import type {
  CanonicalVideoRequest,
  MediaGenerationDetails,
  VideoGenerationPreference,
} from "@zora/shared";
import {
  type AvailableVideoModel,
  getAvailableVideoModels,
  isVideoGenerationModel,
} from "../../generation/providers/registry.js";
import { GenerationError } from "../../generation/utils.js";
import { generateVideo } from "../../generation/video-generation.js";
import { prepareCanonicalVideoRequest } from "../../generation/video-request-service.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import { getAgentConfigurable } from "../agent-config.js";
import {
  formatVideoModelCatalogForAgent,
  modelCatalogField,
} from "../media-model-catalog-prompt.js";
import { resolveVideoRequestWithMetadata } from "../media-preference-merge.js";

import {
  type MediaModelSource,
  mediaDetails,
  videoGenerationDetails,
} from "../media-generation-details.js";
import { manualMediaTaskSchema } from "./manual-media-task-schema.js";
import { extractReferenceAssetIds } from "./reference-assets.js";

// ── Submit function type ───────────────────────────────────────────────────

export type SubmitVideoJobFn = (
  input: CanonicalVideoRequest & {
    title?: string | undefined;
    referenceAssetIds?: string[] | undefined;
  },
  modelSource?: MediaModelSource,
) => Promise<{
  generationDetails?: MediaGenerationDetails;
  jobId: string;
  canvasNodeId?: string;
  canvasInsertError?: string;
  assetId?: string;
  videoUrl?: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
  mimeType?: string;
  providerMetadata?: Record<string, unknown>;
  error?: string;
  pending?: boolean;
}>;

// ── Dynamic schema builder ─────────────────────────────────────────────────

function buildVideoGenerateSchema(
  manual: boolean,
  availableModels?: AvailableVideoModel[],
) {
  const models = manual
    ? []
    : (availableModels ?? getAvailableVideoModels()).filter(
        isVideoGenerationModel,
      );
  const schema = z
    .object({
      title: z
        .string()
        .min(1)
        .describe(
          "Short descriptive title for the generated video, used as metadata so the video content is understood without re-analysis (e.g. 'Autumn forest bus scene', '恐龙追逐镜头')",
        ),
      prompt: z
        .string()
        .describe(
          "Detailed video generation prompt. Be specific about motion, camera angles, lighting, mood, action, and scene transitions.",
        ),
      duration: z
        .number()
        .int()
        .min(1)
        .max(600)
        .optional()
        .describe(
          "Video duration in seconds. Omit to use the selected model default; omit for automatic-duration models. See model descriptions for allowed durations.",
        ),
      resolution: z
        .string()
        .optional()
        .describe("Output resolution supported by the selected model."),
      aspectRatio: z
        .string()
        .optional()
        .describe(
          "Video aspect ratio. 16:9 for landscape, 9:16 for portrait/mobile.",
        ),
      inputImages: z
        .array(z.string())
        .max(50)
        .optional()
        .describe(
          "图生视频的参考图地址。将首帧图放在第一张，其他图片的用途写入提示词。仅选用支持相应参考图输入的模型。",
        ),
      inputVideo: z
        .string()
        .optional()
        .describe(
          "Source video URL for video-to-video editing. Only for models advertising reference-video input.",
        ),
      providerOptions: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          "Provider-owned fields. Consult the selected model description for the namespace and supported fields; never put model or API credentials here.",
        ),
      enableAudio: z
        .boolean()
        .optional()
        .describe(
          "Generate synchronized audio (dialogue, sound effects, ambient). This option is only sent to models that advertise audio capability.",
        ),
    })
    .strict();
  return manual
    ? manualMediaTaskSchema(
        schema.pick({
          title: true,
          prompt: true,
          inputImages: true,
          inputVideo: true,
        }),
        schema,
      )
    : schema.extend({
        model: modelCatalogField(
          "video",
          models,
          formatVideoModelCatalogForAgent(models),
        ),
      });
}

// ── Result type ────────────────────────────────────────────────────────────

type VideoGenerateInput = CanonicalVideoRequest & { title: string };

type VideoGenerateResult = {
  generationDetails?: MediaGenerationDetails;
  summary: string;
  providerMetadata?: Record<string, unknown>;
  title?: string;
  prompt?: string;
  canvasNodeId?: string;
  canvasInsertError?: string;
  assetId?: string;
  videoUrl?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
  error?: string;
  errorCode?: string;
  jobId?: string;
  jobType?: "video_generation";
  jobPending?: boolean;
};

// ── Run function ───────────────────────────────────────────────────────────

export async function runVideoGenerate(
  rawInput: VideoGenerateInput,
  submitVideoJob?: SubmitVideoJobFn,
  availableModels = getAvailableVideoModels(),
  preference?: VideoGenerationPreference,
  config?: unknown,
): Promise<VideoGenerateResult> {
  let input = rawInput;
  const t0 = Date.now();
  const lap = (label: string, extra?: Record<string, unknown>) => {
    structuredLogger.info("video_generate_step", {
      label,
      elapsed_ms: Date.now() - t0,
      ...extra,
    });
  };

  // Filter invalid image references
  if (input.inputImages?.length) {
    const validImages = input.inputImages.filter(
      (img) =>
        img.startsWith("http://") ||
        img.startsWith("https://") ||
        img.startsWith("data:"),
    );
    input = {
      ...input,
      inputImages: validImages.length > 0 ? validImages : undefined,
    };
  }

  let selection: ReturnType<
    typeof resolveVideoRequestWithMetadata<VideoGenerateInput>
  >;
  try {
    selection = resolveVideoRequestWithMetadata(
      input,
      preference,
      availableModels,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      summary: message,
      error: message,
      ...(preference?.mode === "manual"
        ? {
            generationDetails: videoGenerationDetails(
              mediaDetails(
                "video",
                "manual_preference",
                preference.models[0],
                input,
              ),
              preference.models[0] ?? "",
              preference,
            ),
          }
        : {}),
      ...(error instanceof GenerationError ? { errorCode: error.code } : {}),
    };
  }
  const request = selection.request;
  const baseDetails = mediaDetails(
    "video",
    selection.modelSource,
    request.model,
    request,
  );
  let generationDetails = videoGenerationDetails(
    baseDetails,
    request.model,
    preference,
  );
  // Job mode: submit to the local queue and wait for worker
  if (submitVideoJob) {
    try {
      lap("job_submit", { model: request.model });
      const configurable = getAgentConfigurable(config);
      const referenceAssetIds = extractReferenceAssetIds(
        [
          ...(rawInput.inputImages ?? []),
          ...[...(rawInput.keyframes ?? [])]
            .sort((a, b) => a.frame - b.frame)
            .map(({ image }) => image),
          ...(rawInput.inputVideo ? [rawInput.inputVideo] : []),
        ],
        {
          attachmentMap: configurable.user_attachment_map,
          attachments: configurable.user_attachments,
        },
      );
      const jobResult = await submitVideoJob(
        {
          ...request,
          ...(referenceAssetIds.length ? { referenceAssetIds } : {}),
        },
        selection.modelSource,
      );
      generationDetails = jobResult.generationDetails ?? generationDetails;

      if (jobResult.pending || jobResult.error) {
        lap("job_failed", { error: jobResult.error });
        const isTimeout = jobResult.pending === true;
        return {
          generationDetails,
          summary: isTimeout
            ? "Video is still being generated by the server. It will automatically appear on the canvas once ready — no action needed from the user."
            : `Video generation failed with model ${request.model}: ${jobResult.error}. Ask the user to change models in 设置偏好 if needed.`,
          ...(isTimeout
            ? { jobPending: true }
            : jobResult.error
              ? { error: jobResult.error }
              : {}),
          // Expose jobId so frontend can poll for late-arriving results
          // (worker may still succeed after agent poll timeout)
          jobId: jobResult.jobId,
          ...(jobResult.canvasNodeId
            ? { canvasNodeId: jobResult.canvasNodeId }
            : {}),
          ...(jobResult.canvasInsertError
            ? { canvasInsertError: jobResult.canvasInsertError }
            : {}),
          jobType: "video_generation" as const,
        };
      }
      lap("job_complete", { jobId: jobResult.jobId });

      const result: VideoGenerateResult = {
        generationDetails,
        summary: `Generated ${jobResult.durationSeconds ?? request.duration}s video (${jobResult.width ?? 0}x${jobResult.height ?? 0}) via ${request.model}`,
        jobId: jobResult.jobId,
        ...(jobResult.canvasNodeId
          ? { canvasNodeId: jobResult.canvasNodeId }
          : {}),
        ...(jobResult.canvasInsertError
          ? { canvasInsertError: jobResult.canvasInsertError }
          : {}),
        jobType: "video_generation",
        ...(jobResult.assetId ? { assetId: jobResult.assetId } : {}),
        ...(jobResult.providerMetadata
          ? { providerMetadata: jobResult.providerMetadata }
          : {}),
        title: input.title,
        prompt: input.prompt,
        mimeType: jobResult.mimeType ?? "video/mp4",
        ...(jobResult.videoUrl != null ? { videoUrl: jobResult.videoUrl } : {}),
        ...(jobResult.width != null ? { width: jobResult.width } : {}),
        ...(jobResult.height != null ? { height: jobResult.height } : {}),
        ...(jobResult.durationSeconds != null
          ? { durationSeconds: jobResult.durationSeconds }
          : {}),
      };
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      return {
        generationDetails,
        summary: `Video generation failed with model ${request.model}: ${message}`,
        error: message,
        ...(error instanceof GenerationError ? { errorCode: error.code } : {}),
      };
    }
  }

  // Direct mode: call provider directly
  try {
    lap("direct_generate_start", { model: request.model });
    const prepared = prepareCanonicalVideoRequest(request, availableModels);
    generationDetails = {
      ...videoGenerationDetails(
        baseDetails,
        request.model,
        preference,
        prepared.params,
        (availableModels ?? getAvailableVideoModels()).find(
          ({ id }) => id === request.model,
        ),
      ),
      submission: "unconfirmed",
    };
    const result = await generateVideo(prepared.providerName, prepared.params);
    generationDetails = { ...generationDetails, submission: "submitted" };
    lap("direct_generate_done");

    const directResult: VideoGenerateResult = {
      generationDetails,
      summary: `Generated ${result.durationSeconds}s video (${result.width}x${result.height}) via ${request.model}`,
      title: input.title,
      prompt: input.prompt,
      videoUrl: result.url,
      mimeType: result.mimeType,
      width: result.width,
      height: result.height,
      durationSeconds: result.durationSeconds,
    };
    return directResult;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return {
      generationDetails,
      summary: `Video generation failed: ${message}`,
      error: message,
      ...(error instanceof GenerationError ? { errorCode: error.code } : {}),
    };
  }
}

// ── Tool factory ───────────────────────────────────────────────────────────

export function createVideoGenerateTool(deps?: {
  submitVideoJob?: SubmitVideoJobFn;
  preference?: VideoGenerationPreference | undefined;
  availableModels?: AvailableVideoModel[];
}) {
  const manual = deps?.preference?.mode === "manual";
  return tool(
    async (input: VideoGenerateInput, config) => {
      return await runVideoGenerate(
        input,
        deps?.submitVideoJob,
        deps?.availableModels,
        deps?.preference ??
          getAgentConfigurable(config).videoGenerationPreference,
        config,
      );
    },
    {
      name: "generate_video",
      description: manual
        ? "Generate a video with the user’s locked media settings. Pass only the task title, prompt, and reference media. To change the model or generation options, direct the user to 设置偏好."
        : "Choose an available video generation model and compatible parameters for the task, reference images or video, and any duration, resolution, or audio requirements. If no model matches, explain why.",
      schema: buildVideoGenerateSchema(manual, deps?.availableModels),
    },
  );
}
