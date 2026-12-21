import "@testing-library/jest-dom/vitest";
import { ImageSearchSettings } from "@/components/providers/image-search-settings";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  IMAGE_SEARCH_DEFAULT_BASE_URLS,
  type ImageSearchConnectionConfig,
} from "@zora/shared";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";

afterEach(cleanup);
function Form({
  initial = IMAGE_SEARCH_DEFAULT_BASE_URLS.serper,
}: { initial?: string }) {
  const [baseUrl, setBaseUrl] = useState(initial);
  const [value, setValue] = useState<ImageSearchConnectionConfig>({
    engine: "serper",
    priority: 100,
    safeSearch: "moderate",
  });
  return (
    <>
      <ImageSearchSettings
        value={value}
        baseUrl={baseUrl}
        onChange={(next, url) => {
          setValue(next);
          setBaseUrl(url);
        }}
      />
      <output>
        {baseUrl} · {value.priority} · {value.safeSearch}
      </output>
    </>
  );
}

it("switches all four default URLs and presents each engine's quota guidance", () => {
  render(<Form />);
  expect(screen.getByText(/2,500 次免绑卡/)).toBeVisible();
  for (const [engine, label, guidance] of [
    ["tavily", "Tavily", /每月 1,000 次免绑卡/],
    ["brave", "Brave", /Brave Search API/],
    ["serpapi", "SerpAPI", /SerpAPI 当前方案/],
    ["serper", "Serper", /2,500 次免绑卡/],
  ] as const) {
    fireEvent.click(screen.getByText(label, { exact: true }));
    expect(screen.getByText(guidance)).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      IMAGE_SEARCH_DEFAULT_BASE_URLS[engine],
    );
  }
});

it("keeps a custom URL when switching engine, priority and SafeSearch", () => {
  render(<Form initial="https://relay.example/v1" />);
  fireEvent.click(screen.getByText("Tavily", { exact: true }));
  fireEvent.click(screen.getByText("优先 · 10"));
  fireEvent.click(screen.getByText("严格"));
  expect(screen.getByRole("status")).toHaveTextContent(
    "https://relay.example/v1 · 10 · strict",
  );
});
