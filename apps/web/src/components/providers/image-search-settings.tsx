import type {
  ImageSearchConnectionConfig,
  ImageSearchEngine,
} from "@zora/shared";

export const IMAGE_SEARCH_SOURCES = {
  serper: {
    name: "Serper",
    mark: "S",
    quota: "免绑卡 2,500 次",
    description: "通过 Google 图片索引查找参考图。",
    url: "https://serper.dev",
    signup: "前往 Serper 获取 Key",
  },
  tavily: {
    name: "Tavily",
    mark: "T",
    quota: "免绑卡 1,000 次/月",
    description: "面向 Agent 的网页与图片搜索。",
    url: "https://app.tavily.com",
    signup: "前往 Tavily 获取 Key",
  },
} satisfies Record<
  ImageSearchEngine,
  {
    name: string;
    mark: string;
    quota: string;
    description: string;
    url: string;
    signup: string;
  }
>;

export const IMAGE_SEARCH_PRIORITIES = [
  { value: "10", label: "优先 · 10" },
  { value: "100", label: "标准 · 100" },
  { value: "200", label: "备用 · 200" },
];

export const IMAGE_SEARCH_SAFE_SEARCH: Array<{
  value: ImageSearchConnectionConfig["safeSearch"];
  label: string;
}> = [
  { value: "off", label: "关闭" },
  { value: "moderate", label: "适中" },
  { value: "strict", label: "严格" },
];
