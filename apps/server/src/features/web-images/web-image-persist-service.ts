import type { PersistWebImageResponse } from "@zora/shared";
import sharp from "sharp";
import { AGENT_IMAGE_PIXEL_LIMIT } from "../../agent/image-limits.js";
import type { AuthenticatedUser } from "../../database/user.js";
import type { UploadService } from "../uploads/upload-service.js";
import type { WebImageProxyService } from "./web-image-proxy-service.js";

export class WebImagePersistService {
  constructor(
    private readonly proxy: WebImageProxyService,
    private readonly uploads: UploadService,
    private readonly workspaceId: string,
  ) {}
  async persist(
    user: AuthenticatedUser,
    input: {
      proxyToken: string;
      projectId?: string;
      canvasId?: string;
      title?: string;
    },
    workspaceId = this.workspaceId,
  ): Promise<PersistWebImageResponse> {
    const fetched = await this.proxy.fetchForPersist(input.proxyToken);
    const dimensions = await sharp(fetched.buffer, {
      limitInputPixels: AGENT_IMAGE_PIXEL_LIMIT,
    })
      .metadata()
      .catch(() => undefined);
    if (
      !dimensions?.width ||
      !dimensions.height ||
      dimensions.width * dimensions.height > AGENT_IMAGE_PIXEL_LIMIT
    )
      throw Object.assign(new Error("Invalid raster image dimensions"), {
        code: "unsupported_type",
      });
    const extension = fetched.mimeType.split("/")[1] ?? "bin";
    const uploaded = await this.uploads.uploadFile(user, {
      bucket: "project-assets",
      fileName: input.title?.trim() || `web-image.${extension}`,
      fileBuffer: fetched.buffer,
      mimeType: fetched.mimeType,
      workspaceId,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.canvasId ? { canvasId: input.canvasId } : {}),
    });
    return {
      asset: uploaded.asset,
      url: uploaded.url,
      mimeType: fetched.mimeType,
      width: dimensions.width,
      height: dimensions.height,
      ...(fetched.fallback ? { fallback: fetched.fallback } : {}),
    };
  }
}
