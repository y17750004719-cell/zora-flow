import {
  IMAGE_SEARCH_PRIORITIES,
  IMAGE_SEARCH_SAFE_SEARCH,
  IMAGE_SEARCH_SOURCES,
} from "@/components/providers/image-search-settings";
import {
  IMAGE_SEARCH_DEFAULT_BASE_URLS,
  IMAGE_SEARCH_ENGINES,
} from "@zora/shared";
import { expect, it } from "vitest";

it("provides presentation metadata and defaults for every supported engine", () => {
  expect(IMAGE_SEARCH_ENGINES).toEqual(["serper", "tavily"]);
  expect(Object.keys(IMAGE_SEARCH_SOURCES)).toEqual([...IMAGE_SEARCH_ENGINES]);
  expect(Object.keys(IMAGE_SEARCH_DEFAULT_BASE_URLS)).toEqual([
    ...IMAGE_SEARCH_ENGINES,
  ]);
  expect(IMAGE_SEARCH_PRIORITIES.map(({ value }) => value)).toEqual([
    "10",
    "100",
    "200",
  ]);
  expect(IMAGE_SEARCH_SAFE_SEARCH.map(({ value }) => value)).toEqual([
    "off",
    "moderate",
    "strict",
  ]);
});
