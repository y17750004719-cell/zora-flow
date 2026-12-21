"use client";

import {
  SettingsCard,
  SettingsRow,
} from "@/components/settings/settings-primitives";
import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import {
  IMAGE_SEARCH_DEFAULT_BASE_URLS,
  type ImageSearchConnectionConfig,
  type ImageSearchEngine,
} from "@zora/shared";

export const IMAGE_SEARCH_ENGINE_LABELS: Record<ImageSearchEngine, string> = {
  serper: "Serper",
  tavily: "Tavily",
  brave: "Brave",
  serpapi: "SerpAPI",
};
const engineGuidance: Record<ImageSearchEngine, string> = {
  serper:
    "Google 图片索引。Serper.dev 提供 2,500 次免绑卡试用，具体以供应商最新政策为准。",
  tavily:
    "面向 Agent 的网页与图片搜索。每月 1,000 次免绑卡免费额度，具体以供应商最新政策为准。",
  brave: "独立搜索索引。免费额度与绑卡要求请查看 Brave Search API 当前方案。",
  serpapi:
    "结构化 Google 图片搜索。免费额度与绑卡要求请查看 SerpAPI 当前方案。",
};
export function ImageSearchSettings({
  value = { engine: "serper", priority: 100, safeSearch: "moderate" },
  baseUrl,
  onChange,
}: {
  value?: ImageSearchConnectionConfig | undefined;
  baseUrl: string;
  onChange: (value: ImageSearchConnectionConfig, baseUrl: string) => void;
}) {
  return (
    <SettingsCard title="图片搜索" className="divide-y divide-border/70">
      <SettingsRow title="搜索引擎" description={engineGuidance[value.engine]}>
        <SegmentedPlatePicker
          aria-label="搜索引擎"
          value={value.engine}
          size="sm"
          options={Object.entries(IMAGE_SEARCH_ENGINE_LABELS).map(
            ([engine, label]) => ({
              value: engine as ImageSearchEngine,
              label,
            }),
          )}
          onChange={(engine) => {
            const useDefault =
              !baseUrl.trim() ||
              Object.values(IMAGE_SEARCH_DEFAULT_BASE_URLS).includes(
                baseUrl.trim().replace(/\/$/, ""),
              );
            onChange(
              { ...value, engine },
              useDefault ? IMAGE_SEARCH_DEFAULT_BASE_URLS[engine] : baseUrl,
            );
          }}
        />
      </SettingsRow>
      <SettingsRow
        title="优先级"
        description="数值越小越优先，连接异常时自动尝试其他已启用连接。"
      >
        <SegmentedPlatePicker
          aria-label="搜索优先级"
          value={String(value.priority)}
          size="sm"
          options={[
            { value: "10", label: "优先 · 10" },
            { value: "100", label: "标准 · 100" },
            { value: "200", label: "备用 · 200" },
            ...([10, 100, 200].includes(value.priority)
              ? []
              : [
                  {
                    value: String(value.priority),
                    label: String(value.priority),
                  },
                ]),
          ]}
          onChange={(priority) =>
            onChange({ ...value, priority: Number(priority) }, baseUrl)
          }
        />
      </SettingsRow>
      <SettingsRow
        title="SafeSearch"
        description="设置搜索结果的内容过滤程度。"
      >
        <SegmentedPlatePicker
          aria-label="SafeSearch"
          size="sm"
          value={value.safeSearch}
          options={[
            { value: "off", label: "关闭" },
            { value: "moderate", label: "适中" },
            { value: "strict", label: "严格" },
          ]}
          onChange={(safeSearch) => onChange({ ...value, safeSearch }, baseUrl)}
        />
      </SettingsRow>
    </SettingsCard>
  );
}
