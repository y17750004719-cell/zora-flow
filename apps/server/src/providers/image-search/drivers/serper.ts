import {
  type ImageSearchDriver,
  asRecord,
  normalizeCandidate,
  requestSearch,
  rows,
  searchTerms,
} from "../types.js";

export const searchSerper: ImageSearchDriver = async (connection, input) => {
  const { safeSearch } = connection.imageSearchConfig;
  const data = asRecord(
    await requestSearch(connection, "/images", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": connection.apiKey,
      },
      body: JSON.stringify({
        q: searchTerms(input),
        num: input.count,
        safe: safeSearch === "off" ? "off" : "active",
      }),
    }),
  );
  return rows(data.images).flatMap((item) =>
    normalizeCandidate({
      imageUrl: item.imageUrl,
      thumbnailUrl: item.thumbnailUrl,
      title: item.title,
      sourceUrl: item.link,
      sourceName: item.source,
      width: item.imageWidth,
      height: item.imageHeight,
    }),
  );
};
