import { expect, it } from "vitest";
import { reconcileImageJobBlocks } from "../../../apps/server/src/features/jobs/image-job-results.js";

it("restores a pending video title from its input", () => {
  const blocks = reconcileImageJobBlocks(
    [
      {
        type: "tool",
        toolName: "generate_video",
        toolCallId: "call",
        status: "completed",
        input: { title: "作品" },
        output: { jobId: "job" },
      },
    ],
    new Map([
      [
        "job",
        {
          status: "succeeded",
          job_type: "video_generation",
          result: {
            signed_url: "https://example.com/video.mp4",
            mime_type: "video/mp4",
            width: 1280,
            height: 720,
          },
        },
      ],
    ]),
  );
  expect(blocks).toMatchObject([
    { artifacts: [{ type: "video", title: "作品" }] },
  ]);
});

it("marks a result reconciled after a canceled turn without changing job status", () => {
  const blocks = reconcileImageJobBlocks(
    [
      {
        type: "tool",
        toolName: "generate_image",
        toolCallId: "call",
        status: "completed",
        output: { jobId: "job", jobPending: true },
      },
    ],
    new Map([
      [
        "job",
        {
          status: "succeeded",
          job_type: "image_generation",
          result: {
            signed_url: "https://example.com/image.png",
            mime_type: "image/png",
            width: 10,
            height: 10,
          },
        },
      ],
    ]),
    true,
  );
  expect(blocks).toMatchObject([
    {
      outputSummary: "生成完成（取消后到达）",
      output: { jobStatus: "succeeded", jobPending: false },
      artifacts: [{ type: "image" }],
    },
  ]);
});
