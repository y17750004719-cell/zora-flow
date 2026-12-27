// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { MediaGenerationDetailsView } from "@/components/chat/media-generation-details";
import { VideoArtifactCard } from "@/components/chat/tool-media-preview";
import { getAssetUrl } from "@/lib/server-api";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/lib/server-api", () => ({ getAssetUrl: vi.fn() }));
const artifact = {
  type: "video" as const,
  assetId: "synthetic-asset",
  url: "https://expired.invalid/video.webm",
  mimeType: "video/webm",
  width: 128,
  height: 72,
  title: "作品.webm",
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("refreshes an expired playback URL", async () => {
  vi.mocked(getAssetUrl).mockResolvedValue({
    url: "https://example.test/fresh.webm",
  });
  const { container } = render(
    <VideoArtifactCard artifact={artifact} accessToken="synthetic" />,
  );
  const video = container.querySelector("video");
  if (!video) throw new Error("missing video");
  fireEvent.error(video);
  await waitFor(() =>
    expect(video).toHaveAttribute("src", "https://example.test/fresh.webm"),
  );
  expect(getAssetUrl).toHaveBeenCalledWith("synthetic", "synthetic-asset");
});

it("retries an expired download and uses its actual media extension", async () => {
  vi.mocked(getAssetUrl).mockResolvedValue({
    url: "https://example.test/fresh.webm",
  });
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 403 })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      blob: async () => new Blob(["video"], { type: "video/webm" }),
    });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: vi.fn(() => "blob:synthetic"),
      revokeObjectURL: vi.fn(),
    }),
  );
  let filename = "";
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    filename = this.download;
  });
  render(<VideoArtifactCard artifact={artifact} accessToken="synthetic" />);
  fireEvent.click(screen.getByRole("button", { name: "下载视频" }));
  await waitFor(() => expect(filename).toBe("作品.webm"));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(getAssetUrl).toHaveBeenCalledWith("synthetic", "synthetic-asset");
});

it("shows video dimensions, duration, and canvas insertion error in details", () => {
  const block = {
    type: "tool" as const,
    toolCallId: "video",
    toolName: "generate_video",
    status: "completed" as const,
    artifacts: [
      { ...artifact, durationSeconds: 4, canvasInsertError: "画布写入失败" },
    ],
  };
  render(<MediaGenerationDetailsView block={block} details={undefined} />);
  expect(screen.getByText("视频尺寸：128 × 72 px")).toBeInTheDocument();
  expect(screen.getByText("视频时长：4 秒")).toBeInTheDocument();
  expect(screen.getByText("画布写入失败")).toBeInTheDocument();
});
