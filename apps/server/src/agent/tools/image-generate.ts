import { isLayerDecompositionOnlyModel } from "@zora/shared";
import {
  IMAGE_ASPECT_RATIO_AUTO,
  type MediaGenerationDetails,
  imageModelSupportsAspectRatio,
} from "@zora/shared";
import type {
  ImageGenerationOptions,
  ImageGenerationPreference,
  ImageOutputOptions,
} from "@zora/shared";
import { tool } from "langchain";
import { z } from "zod";
import {
  type MediaModelSource,
  imageGenerationDetails,
  mediaDetails,
} from "../media-generation-details.js";

import type { LocalClient } from "../../database/user.js";
import { generatePreparedImage } from "../../generation/image-generation.js";
import { imageOutputFields } from "../../generation/image-options.js";
import { prepareCanonicalImageRequest } from "../../generation/image-request-service.js";
import { imageRequestFields } from "../../generation/image-request.js";
import {
  type AvailableModel,
  getAvailableImageModels,
} from "../../generation/providers/registry.js";
import { GenerationError } from "../../generation/utils.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import { getAgentConfigurable } from "../agent-config.js";
import type { ImageVision } from "../image-vision.js";
import {
  formatImageModelCatalogForAgent,
  modelCatalogField,
} from "../media-model-catalog-prompt.js";
import { resolveImageRequestWithMetadata } from "../media-preference-merge.js";
import { createAsset } from "./asset-service.js";
import { manualMediaTaskSchema } from "./manual-media-task-schema.js";
import { extractReferenceAssetIds } from "./reference-assets.js";
import { resolveAssetImages } from "./resolve-asset-images.js";

function buildImageGenerateSchema(
  manual: boolean,
  availableModels?: readonly AvailableModel[],
  autoRatioModel?: AvailableModel,
) {
  const models = manual
    ? []
    : (availableModels ?? getAvailableImageModels()).filter(
        (model) => !isLayerDecompositionOnlyModel(model.imageCapabilities),
      );
  const schema = z
    .object({
      title: z
        .string()
        .min(1)
        .describe(
          "Short descriptive title for the generated image, used as metadata so the image content is understood without re-analysis",
        ),
      prompt: z.string().min(1).describe("Detailed image generation prompt"),
      aspectRatio: imageRequestFields.aspectRatio,
      resolution: imageRequestFields.resolution.describe(
        "Output resolution supported by the selected model, including 1.5k for Seedream 5.5.",
      ),
      quality: imageRequestFields.quality.describe(
        "Sampling quality supported by the selected model.",
      ),
      thinkingLevel: imageRequestFields.thinkingLevel.describe(
        "Thinking level supported by the selected model.",
      ),
      inputFidelity: imageRequestFields.inputFidelity,
      background: imageOutputFields.background,
      outputCompression: imageOutputFields.outputCompression,
      complexity: imageOutputFields.complexity,
      moderation: imageOutputFields.moderation,
      frameCount: imageOutputFields.frameCount,
      frameDurationMs: imageOutputFields.frameDurationMs,
      svg: imageOutputFields.svg,

      outputFormat: imageRequestFields.outputFormat
        .optional()
        .describe(
          "输出格式。GIF 仅用于明确支持 GIF 动画的模型。默认使用自动尺寸，用户明确要求固定尺寸时才指定。invalid_gif_size 表示尺寸与帧数的组合未通过本地校验，尚未发起生成。先说明冲突，可改用自动尺寸或减少帧数。涉及用户硬性要求时，先确认允许调整的参数。",
        ),
      inputImages: z
        .array(z.string())
        .optional()
        .describe(
          "Reference images for editing/transformation: imageRef values from list_images/view_images/generate_image, or current input image asset IDs/URLs. Respect the selected model’s input modes and image limit.",
        ),
    })
    .strict();
  if (manual) {
    const task = schema.pick({ title: true, prompt: true, inputImages: true });
    const ratios = autoRatioModel?.imageCapabilities?.aspectRatios;
    return manualMediaTaskSchema(
      autoRatioModel
        ? task.extend({
            aspectRatio: imageRequestFields.aspectRatio.describe(
              `Optional concrete W:H ratio for the locked model${ratios ? ` (${ratios.join(", ")})` : ""}. Omit to let the provider choose when supported. Never pass "auto".`,
            ),
          })
        : task,
      schema,
    );
  }
  return schema.extend({
    size: imageRequestFields.size.describe(
      "Optional exact WxH pixel size when supported by the selected model. Use size or aspectRatio to specify framing, or omit both to let the provider choose when supported.",
    ),
    model: modelCatalogField(
      "image",
      models,
      formatImageModelCatalogForAgent(models),
    ),
  });
}

type ImageGenerateInput = ImageGenerationOptions &
  ImageOutputOptions & {
    title: string;
    prompt: string;
    model?: string | undefined;
    inputImages?: string[];
  };

type ImageGenerateResult = {
  generationDetails?: MediaGenerationDetails;
  summary: string;
  title?: string;
  assetId?: string;
  imageUrl?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  error?: string;
  errorCode?: string;
  jobId?: string;

  canvasNodeId?: string;
  canvasInsertError?: string;
  jobType?: "image_generation";
  jobPending?: boolean;
};

/**
 * Optional function to persist a generated image to OSS.
 * Accepts the ephemeral URL and returns a persistent signed URL.
 */
export type PersistImageFn = (
  sourceUrl: string,
  mimeType: string,
  prompt: string,
) => Promise<{ url: string; assetId: string }>;

/**
 * Submit an image generation job and wait for it to complete.
 * Returns the final result: signed_url on success, error on failure.
 */
export type SubmitImageJobFn = (
  input: ImageGenerationOptions &
    ImageOutputOptions & {
      prompt: string;
      title: string;
      model: string;
      aspectRatioMode?: "provider" | undefined;
      inputImages?: string[] | undefined;
      referenceAssetIds?: string[] | undefined;
    },
  modelSource?: MediaModelSource,
) => Promise<{
  generationDetails?: MediaGenerationDetails;
  jobId: string;

  canvasNodeId?: string;
  canvasInsertError?: string;
  assetId?: string;
  imageUrl?: string;
  width?: number;
  height?: number;
  mimeType?: string;
  error?: string;
  pending?: boolean;
}>;

export async function runImageGenerate(
  initialInput: ImageGenerateInput,
  persistImage?: PersistImageFn,
  submitImageJob?: SubmitImageJobFn,
  attachmentMap?: Record<string, string>,
  config?: unknown,
  localStorageRoot?: string,
  explicitPreference?: ImageGenerationPreference,
  mentionedModelIds?: readonly string[],
  originalReferenceAssetIds: readonly string[] = [],
): Promise<ImageGenerateResult> {
  const t0 = Date.now();
  const configurable = getAgentConfigurable(config);
  let selection: ReturnType<
    typeof resolveImageRequestWithMetadata<ImageGenerateInput>
  >;
  const preference =
    explicitPreference ?? configurable.imageGenerationPreference;
  try {
    selection = resolveImageRequestWithMetadata(
      initialInput,
      preference,
      mentionedModelIds,
    );
  } catch (error) {
    return {
      summary: error instanceof Error ? error.message : String(error),
      error: error instanceof GenerationError ? error.code : "invalid_input",
      ...(preference?.mode === "manual"
        ? {
            generationDetails: imageGenerationDetails(
              mediaDetails(
                "image",
                "manual_preference",
                preference.models[0],
                initialInput,
              ),
              preference,
            ),
          }
        : {}),
    };
  }
  let input = selection.request;
  const referenceAssetIds = [
    ...new Set([
      ...originalReferenceAssetIds,
      ...extractReferenceAssetIds(input.inputImages, {
        attachmentMap,
        attachments: configurable.user_attachments,
      }),
    ]),
  ];
  const baseDetails = mediaDetails(
    "image",
    selection.modelSource,
    input.model,
    input,
  );
  let generationDetails = imageGenerationDetails(baseDetails, preference);
  let localClient: LocalClient | undefined;
  if (configurable.createUserClient && configurable.access_token) {
    localClient = configurable.createUserClient(configurable.access_token);
  }
  const lap = (label: string, extra?: Record<string, unknown>) => {
    structuredLogger.info("image_generate_step", {
      label,
      elapsed_ms: Date.now() - t0,
      ...extra,
    });
  };

  // Resolve assetId references in inputImages to data URIs
  // Supports: 1) attachmentMap (current request), 2) URLs, 3) UUID assetIds (conversation history)
  if (input.inputImages?.length) {
    lap("resolving_asset_images", { count: input.inputImages.length });

    const { resolved, errors } = await resolveAssetImages(
      input.inputImages,
      attachmentMap,
      localClient,
      localStorageRoot,
    );

    if (errors.length > 0) {
      structuredLogger.warn("image_generate_asset_resolution_failed", {
        errorCount: errors.length,
        errors,
      });
    }

    if (resolved.length === 0 && input.inputImages.length > 0) {
      return {
        summary: `No valid input images could be resolved. ${errors.length > 0 ? `Errors: ${errors.map((e) => `${e.assetId.slice(0, 8)}: ${e.error}`).join("; ")}` : "Please provide valid image URLs or select images from the canvas."}`,
        error: "missing_input_images",
        generationDetails,
      };
    }

    input = { ...input, inputImages: resolved };
    lap("asset_images_resolved", {
      resolved: resolved.length,
      errors: errors.length,
    });
  }

  // Job mode: submit to the local queue and wait for worker to complete
  if (submitImageJob) {
    try {
      lap("job_submit", { model: input.model });
      const jobResult = await submitImageJob(
        {
          // Keep the Agent transport canonical. The queue adapter prepares and
          // validates this same request before persisting the job payload.
          ...input,
          ...(input.inputImages ? { inputImages: input.inputImages } : {}),
          ...(referenceAssetIds.length ? { referenceAssetIds } : {}),
        },
        selection.modelSource,
      );
      generationDetails = jobResult.generationDetails ?? generationDetails;

      if (jobResult.pending) {
        return {
          generationDetails,
          summary:
            "Image generation continues in the background. No new image is ready yet. It will appear on the canvas when ready. Do not view or evaluate older images, or resubmit this request.",
          jobId: jobResult.jobId,
          ...(jobResult.canvasNodeId
            ? { canvasNodeId: jobResult.canvasNodeId }
            : {}),
          ...(jobResult.canvasInsertError
            ? { canvasInsertError: jobResult.canvasInsertError }
            : {}),
          jobType: "image_generation",
          jobPending: true,
        };
      }

      if (jobResult.error) {
        lap("job_failed", { error: jobResult.error });
        return {
          generationDetails,
          summary: `Image generation failed with model ${input.model}: ${jobResult.error}. Do not automatically retry; let the user decide whether to try again.`,
          error: jobResult.error,
          // Expose jobId so frontend can poll for late-arriving results
          // (worker may still succeed after agent poll timeout)
          jobId: jobResult.jobId,
          ...(jobResult.canvasNodeId
            ? { canvasNodeId: jobResult.canvasNodeId }
            : {}),
          ...(jobResult.canvasInsertError
            ? { canvasInsertError: jobResult.canvasInsertError }
            : {}),
          jobType: "image_generation" as const,
        };
      }
      lap("job_complete", { jobId: jobResult.jobId });

      const result: ImageGenerateResult = {
        generationDetails,
        summary: `Generated image (${jobResult.width ?? 0}x${jobResult.height ?? 0}) via ${input.model}`,
        title: input.title,
        jobId: jobResult.jobId,
        ...(jobResult.canvasNodeId
          ? { canvasNodeId: jobResult.canvasNodeId }
          : {}),
        ...(jobResult.canvasInsertError
          ? { canvasInsertError: jobResult.canvasInsertError }
          : {}),
        ...(jobResult.assetId != null ? { assetId: jobResult.assetId } : {}),
        imageUrl: jobResult.imageUrl ?? "",
        mimeType: jobResult.mimeType ?? "image/png",
        ...(jobResult.width != null ? { width: jobResult.width } : {}),
        ...(jobResult.height != null ? { height: jobResult.height } : {}),
      };
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      return {
        generationDetails,
        summary: `Image generation failed with model ${input.model}: ${message}`,
        error: message,
        ...(error instanceof GenerationError ? { errorCode: error.code } : {}),
      };
    }
  }

  // Direct generation: resolve provider from model ID via registry
  try {
    lap("direct_generate_start", { model: input.model });
    const prepared = prepareCanonicalImageRequest(input);
    generationDetails = {
      ...imageGenerationDetails(baseDetails, preference, prepared),
      submission: "unconfirmed",
    };
    const result = await generatePreparedImage(prepared);
    generationDetails = { ...generationDetails, submission: "submitted" };
    lap("direct_generate_done", { width: result.width, height: result.height });

    let imageUrl = result.url;
    let assetId: string | undefined;
    if (persistImage) {
      try {
        const persisted = await persistImage(
          result.url,
          result.mimeType,
          input.prompt,
        );
        imageUrl = persisted.url;
        assetId = persisted.assetId;
        lap("persist_image_done");
      } catch {
        // Fall back to ephemeral URL if upload fails
      }
    }

    if (!assetId && localClient && configurable.workspace_id) {
      try {
        assetId = await createAsset(localClient, {
          workspaceId: configurable.workspace_id,
          ...(configurable.project_id
            ? { projectId: configurable.project_id }
            : {}),
          url: imageUrl,
          mimeType: result.mimeType,
          width: result.width,
          height: result.height,
          title: input.title,
          prompt: input.prompt,
          model: input.model,
          version: 1,
        });
        lap("asset_created", { assetId });
      } catch (error) {
        // Image generation remains successful when asset indexing is unavailable.
        structuredLogger.error("image_generate_asset_record_failed", { error });
      }
    }

    const directResult: ImageGenerateResult = {
      generationDetails,
      summary: `Generated image (${result.width}x${result.height}) via ${input.model}`,
      title: input.title,
      ...(assetId ? { assetId } : {}),
      imageUrl,
      mimeType: result.mimeType,
      width: result.width,
      height: result.height,
    };
    return directResult;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return {
      generationDetails,
      summary: `Image generation failed: ${message}`,
      error: message,
      ...(error instanceof GenerationError ? { errorCode: error.code } : {}),
    };
  }
}

export function createImageGenerateTool(deps?: {
  imageVision?: ImageVision;
  preference?: ImageGenerationPreference | undefined;
  mentionedModelIds?: readonly string[] | undefined;
  availableModels?: readonly AvailableModel[];
  localStorageRoot?: string;
  persistImage?: PersistImageFn;
  submitImageJob?: SubmitImageJobFn;
}) {
  const manual = deps?.preference?.mode === "manual";
  const model =
    manual && deps.preference?.params?.aspectRatio === IMAGE_ASPECT_RATIO_AUTO
      ? (deps.availableModels ?? getAvailableImageModels()).find(
          ({ id }) => id === deps.preference?.models[0],
        )
      : undefined;
  const autoRatioModel = imageModelSupportsAspectRatio(model?.imageCapabilities)
    ? model
    : undefined;
  return tool(
    async (initialInput: ImageGenerateInput, config) => {
      let input = initialInput;
      const imageVision = deps?.imageVision;
      const configurable = getAgentConfigurable(config);
      const attachmentMap = configurable.user_attachment_map;
      const referenceAssetIds = extractReferenceAssetIds(input.inputImages, {
        attachmentMap,
        attachments: configurable.user_attachments,
      });
      if (imageVision && input.inputImages?.length) {
        try {
          input = {
            ...input,
            inputImages: await Promise.all(
              input.inputImages.map((ref) =>
                /^(asset|message|canvas|generated|web):/.test(ref)
                  ? imageVision.resolveReference(ref, config)
                  : ref,
              ),
            ),
          };
        } catch {
          const preference =
            deps?.preference ?? configurable.imageGenerationPreference;
          return {
            summary:
              "Reference image could not be read. Use list_images to find an accessible image.",
            error: "missing_input_images",
            ...(preference?.mode === "manual"
              ? {
                  generationDetails: imageGenerationDetails(
                    mediaDetails(
                      "image",
                      "manual_preference",
                      preference.models[0],
                      initialInput,
                    ),
                    preference,
                  ),
                }
              : {}),
          };
        }
      }
      const result = await runImageGenerate(
        input,
        deps?.persistImage,
        deps?.submitImageJob,
        attachmentMap,
        config,
        deps?.localStorageRoot,
        deps?.preference,
        deps?.mentionedModelIds,
        referenceAssetIds,
      );
      return !result.error &&
        (result.assetId || result.imageUrl) &&
        deps?.imageVision
        ? {
            ...result,
            imageRef: deps.imageVision.rememberGenerated(config, {
              ...result,
              prompt: input.prompt,
            }),
          }
        : result;
    },
    {
      name: "generate_image",
      description: manual
        ? `Generate an image with the user’s locked media settings. Pass the task title, prompt, and reference images.${autoRatioModel ? " Only aspectRatio is adjustable: honor an explicit supported ratio, otherwise prefer the actual edit target’s ratio (not a style reference), or choose for the composition when generating from text. Omit when unknown or unsupported by the model unless the user explicitly requested an unsupported ratio; in that case explain the limitation." : " No generation parameters are adjustable."} To change locked options, direct the user to 设置偏好.`
        : "Choose an available image model and compatible parameters for this task and its reference images. Honor a single structured image-model mention; if no model matches the requirements, explain why.",
      schema: buildImageGenerateSchema(
        manual,
        deps?.availableModels,
        autoRatioModel,
      ),
    },
  );
}
