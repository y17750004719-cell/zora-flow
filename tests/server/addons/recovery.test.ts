import { ZhenzhenVideoProvider } from "@zora/addon-zhenzhen/server/video-provider";
import { describe, expect, it, vi } from "vitest";
import { resolveAsyncVideo } from "../../../apps/server/src/features/jobs/executors/async-video.js";

describe("opaque provider task recovery", () => {
  it.each([
    ["legacy-id", "/v1/videos/legacy-id"],
    ["zz:task-video:new-id", "/v1/video/generations/new-id"],
    ["zz:minimax-v2:v2-id", "/v2/query/video_generation/v2-id"],
  ])("resumes %s using queries only", async (id, path) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        status: "SUCCESS",
        result_url: "https://cdn/video.mp4",
      }),
    );
    const provider = new ZhenzhenVideoProvider("fake", {
      name: "ZHENZHEN/z-video",
      models: [],
      fetch: fetchImpl,
    });
    const persist = vi.fn(async (_fields: Record<string, unknown>) => {});
    const result = await resolveAsyncVideo(
      provider,
      { model: "old-config-removed", prompt: "", resolution: "native1080p" },
      { vendor_prediction_id: id, attempt_count: 3 },
      persist,
    );
    expect(result.width).toBe(1920);
    expect(result.height).toBe(1080);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`https://api.seedance.nz${path}`);
    expect(fetchImpl.mock.calls[0]?.[1]?.method).not.toBe("POST");
    expect(persist.mock.calls[0]?.[0]).toMatchObject({
      vendor_output: { provider_metadata: { taskId: id.split(":").at(-1) } },
    });
  });
  it("never repeats a paid submission whose task ID was not persisted", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const provider = new ZhenzhenVideoProvider("fake", {
      name: "ZHENZHEN/z-video",
      models: [],
      fetch: fetchImpl,
    });
    await expect(
      resolveAsyncVideo(
        provider,
        { model: "unknown", prompt: "scene" },
        { generation_started_at: new Date().toISOString() },
        async () => {},
      ),
    ).rejects.toMatchObject({ code: "provider_recovery_unavailable" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
