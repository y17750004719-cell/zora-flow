import { ZhenzhenVideoError } from "@zora/addon-zhenzhen/server/errors";
import { videoGenerationPayloadSchema } from "@zora/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bridgeAddon } from "../../../apps/server/src/addons/registry.js";
import {
  type SubmitVideoJobFn,
  createVideoGenerateTool,
  runVideoGenerate,
} from "../../../apps/server/src/agent/tools/video-generate.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { registerAllProviders } from "../../../apps/server/src/generation/providers/register-all.js";
import {
  clearProviders,
  getAvailableVideoModels,
} from "../../../apps/server/src/generation/providers/registry.js";
import { GenerationError } from "../../../apps/server/src/generation/utils.js";
import {
  fromVideoJobPayload,
  prepareCanonicalVideoRequest,
} from "../../../apps/server/src/generation/video-request-service.js";

afterEach(clearProviders);
const native = "seedance-2.5-standard-draft-to-video";
const model = `ZHENZHEN/z-video:${native}`;
function register(enabled = true) {
  registerAllProviders(
    loadServerEnv(
      {
        providerConnections: [
          {
            providerId: "ZHENZHEN",
            connectionId: "z-video",
            protocol: "openai-video",
            baseUrl: "https://api.seedance.nz/v1",
            apiKey: "fake",
            models: [native, "Topaz-Upscale-LowPirce", "MiniMax-H3"],
            capabilities: ["video"],
            enabled,
          },
        ],
      },
      {},
    ),
  );
}
describe("configured add-on models through the host registry", () => {
  it("preserves canvas video operations without exposing them to the Agent", async () => {
    register();
    const models = getAvailableVideoModels();
    expect(models).toHaveLength(3);
    expect(models[0]).not.toHaveProperty("limits");
    expect(models[0]).toHaveProperty("details.rules.operation", "finalize");
    const submit = vi.fn<SubmitVideoJobFn>().mockResolvedValue({
      jobId: "local-job",
      providerMetadata: { taskId: "final-task" },
    });
    const providerOptions = {
      zhenzhen: { metadata: { draft_task_id: "draft" } },
    };
    expect(
      prepareCanonicalVideoRequest({ model, prompt: "", providerOptions })
        .params,
    ).toEqual({ model, prompt: "", providerOptions });
    expect(() =>
      prepareCanonicalVideoRequest({
        model,
        prompt: "",
        providerOptions: { zhenzhen: { metadata: {} } },
      }),
    ).toThrow(/draft_task_id/);
    const result = await runVideoGenerate(
      { model, title: "Final", prompt: "", providerOptions },
      submit,
    );
    expect(result).toMatchObject({
      errorCode: "model_not_found",
      summary: expect.stringContaining(model),
    });
    const tool = createVideoGenerateTool({ submitVideoJob: submit });
    expect(
      tool.schema.safeParse({ model, title: "Final", prompt: "" }).success,
    ).toBe(false);
    expect(
      tool.schema.safeParse({
        model: "ZHENZHEN/z-video:MiniMax-H3",
        title: "Generate",
        prompt: "Animate a city",
      }).success,
    ).toBe(true);
    expect(submit).not.toHaveBeenCalled();
  });
  it("keeps a disabled add-on out of the model registry", () => {
    register(false);
    expect(getAvailableVideoModels()).toEqual([]);
  });
});

it("translates coded addon failures at the host boundary", async () => {
  const error = new ZhenzhenVideoError(
    "fixture",
    "invalid_input",
    "Invalid video options",
  );
  const plain = new Error("Other failure");
  const provider = bridgeAddon({
    name: "addon/video",
    validate() {
      throw error;
    },
    async submit() {
      throw error;
    },
    async poll() {
      throw plain;
    },
  });
  const expected = {
    name: "GenerationError",
    provider: "addon/video",
    code: "invalid_input",
    message: "Invalid video options",
  };
  expect(() => provider.validate()).toThrow(GenerationError);
  expect(() => provider.validate()).toThrow(expect.objectContaining(expected));
  await expect(provider.submit()).rejects.toMatchObject(expected);
  await expect(provider.poll()).rejects.toBe(plain);
});

it("reads retired video job payloads without routing them to an addon", () => {
  register();
  const stored = videoGenerationPayloadSchema.parse({
    model: "openai/legacy:sora-2",
    prompt: "Animate this",
    duration: 4,
    resolution: "720p",
    aspect_ratio: "16:9",
    input_video: "https://fixture.test/clip.mp4",
    enable_audio: false,
    provider_options: { legacy: { author: "test" } },
  });
  const request = fromVideoJobPayload(stored);
  expect(request).toMatchObject({
    model: stored.model,
    duration: 4,
    aspectRatio: "16:9",
    inputVideo: stored.input_video,
    enableAudio: false,
    providerOptions: stored.provider_options,
  });
  expect(() => prepareCanonicalVideoRequest(request)).toThrow(
    expect.objectContaining({ code: "model_not_found" }),
  );
});
