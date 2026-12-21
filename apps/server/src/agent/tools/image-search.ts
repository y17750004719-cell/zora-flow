import { type ImageSearchOutput, imageSearchEngineSchema } from "@zora/shared";
import { tool } from "langchain";
import { z } from "zod";
import type { ProviderConnection } from "../../config/env.js";
import type { WebImageProxyRegistry } from "../../features/web-images/proxy-token-registry.js";
import {
  fitVisualReferences,
  issueWebImage,
} from "../../features/web-images/web-reference-images.js";
import type { ImageSearchRouter } from "../../providers/image-search/router.js";
import type { ImageVision } from "../image-vision.js";

const schema = z.object({
  query: z.string().trim().min(1).max(200),
  count: z.number().int().min(1).max(12).optional(),
  site: z.string().trim().min(1).max(120).optional(),
  provider: z.enum(imageSearchEngineSchema.options).optional(),
});

export function createImageSearchTool(deps: {
  router: ImageSearchRouter;
  connections: ProviderConnection[];
  registry: WebImageProxyRegistry;
  imageVision: Pick<ImageVision, "rememberWebImages">;
}) {
  return tool(
    async (
      { query, count, site, provider },
      runtime,
    ): Promise<ImageSearchOutput> => {
      const result = await deps.router.search(deps.connections, {
        query,
        count: count ?? 8,
        ...(site ? { site } : {}),
        ...(provider ? { provider } : {}),
      });
      const output = fitVisualReferences({
        ...result,
        query,
        summary: result.error ?? "没有找到符合条件的参考图。",
        images: result.images.flatMap((image) =>
          issueWebImage(deps.registry, image),
        ),
      });
      if (!result.error)
        output.summary = output.images.length
          ? `找到 ${output.images.length} 张参考图。`
          : "没有找到符合条件的参考图。";
      deps.imageVision.rememberWebImages(runtime, output.images);
      return output;
    },
    {
      name: "image_search",
      description:
        "Search for visual references by keyword. Returns source links and web: references. Use view_images to inspect selected results before describing visual details.",
      schema,
    },
  );
}
