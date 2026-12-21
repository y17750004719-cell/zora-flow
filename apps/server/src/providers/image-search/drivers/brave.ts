import {
  type ImageSearchDriver,
  asRecord,
  normalizeCandidate,
  requestSearch,
  rows,
  searchTerms,
} from "../types.js";

export const searchBrave: ImageSearchDriver = async (connection, input) => {
  const query = new URLSearchParams({
    q: searchTerms(input),
    count: String(input.count),
    safesearch: connection.imageSearchConfig.safeSearch,
  });
  const data = asRecord(
    await requestSearch(connection, `/res/v1/images/search?${query}`, {
      headers: {
        "X-Subscription-Token": connection.apiKey,
        Accept: "application/json",
      },
    }),
  );
  return rows(data.results).flatMap((item) => {
    const properties = asRecord(item.properties);
    return normalizeCandidate({
      imageUrl: properties.url,
      thumbnailUrl: asRecord(item.thumbnail).src,
      title: item.title,
      sourceUrl: item.url,
      sourceName: item.source,
      width: properties.width,
      height: properties.height,
    });
  });
};
