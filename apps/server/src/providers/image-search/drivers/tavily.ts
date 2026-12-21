import { publicWebUrl } from "../../../features/web-images/web-image-proxy-service.js";
import {
  type ImageSearchDriver,
  asRecord,
  normalizeCandidate,
  requestSearch,
  rows,
} from "../types.js";

export const searchTavily: ImageSearchDriver = async (connection, input) => {
  const data = asRecord(
    await requestSearch(connection, "/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${connection.apiKey}`,
      },
      body: JSON.stringify({
        query: input.query,
        max_results: input.count,
        search_depth: "basic",
        include_images: true,
        include_image_descriptions: true,
        ...(input.site ? { include_domains: [input.site] } : {}),
      }),
    }),
  );
  const sources = rows(data.results).flatMap((result) => {
    const url = publicWebUrl(result.url);
    return url
      ? [
          {
            url,
            host: new URL(url).hostname,
            title: result.title,
            imageUrl: result.image_url,
          },
        ]
      : [];
  });
  const images: unknown[] = Array.isArray(data.images) ? data.images : [];
  return images.flatMap((image) => {
    const item = asRecord(image);
    const imageUrl = publicWebUrl(typeof image === "string" ? image : item.url);
    if (!imageUrl) return [];
    const host = new URL(imageUrl).hostname;
    const source =
      sources.find((result) => publicWebUrl(result.imageUrl) === imageUrl) ??
      sources.find((result) => result.host === host);
    return normalizeCandidate({
      imageUrl,
      title: item.description ?? source?.title,
      sourceUrl: source?.url,
      sourceName: source?.host,
    });
  });
};
