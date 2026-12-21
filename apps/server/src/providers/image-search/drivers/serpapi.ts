import {
  type ImageSearchDriver,
  ImageSearchProviderError,
  asRecord,
  normalizeCandidate,
  requestSearch,
  rows,
  searchTerms,
} from "../types.js";

export const searchSerpApi: ImageSearchDriver = async (connection, input) => {
  const query = new URLSearchParams({
    engine: "google_images",
    q: searchTerms(input),
    num: String(input.count),
    safe: connection.imageSearchConfig.safeSearch === "off" ? "off" : "active",
    api_key: connection.apiKey,
  });
  const data = asRecord(
    await requestSearch(connection, `/search.json?${query}`),
  );
  if (data.error) throw new ImageSearchProviderError("invalid_response");
  return rows(data.images_results).flatMap((item) =>
    normalizeCandidate({
      imageUrl: item.original,
      thumbnailUrl: item.thumbnail,
      title: item.title,
      sourceUrl: item.link,
      sourceName: item.source,
      width: item.original_width,
      height: item.original_height,
    }),
  );
};
