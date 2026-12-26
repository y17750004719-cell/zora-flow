"use client";

import {
  type ModelKind,
  groupGenerationModels,
  matchesModelGroup,
  preferredModelSpec,
} from "@/components/settings/generation-model-groups";
import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { fetchImageModels, fetchVideoModels } from "@/lib/server-api";

import { ModelDetails } from "./settings/generation-models/model-details-panel";
import { ModelList } from "./settings/generation-models/model-list-sidebar";
import { useModelDirectory } from "./settings/generation-models/use-model-directory";

export function GenerationModelsSection() {
  const [kind, setKind] = useState<ModelKind>("image");
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<
    Partial<
      Record<ModelKind, { groupId: string; specId?: string; query?: string }>
    >
  >({});
  const { directory: images, load: loadImages } = useModelDirectory(
    fetchImageModels,
    "image",
  );
  const { directory: videos, load: loadVideos } = useModelDirectory(
    fetchVideoModels,
    "video",
  );

  useEffect(() => {
    void loadImages();
  }, [loadImages]);

  const directory = kind === "image" ? images : videos;
  const groups = useMemo(
    () => groupGenerationModels(kind, directory.models),
    [kind, directory.models],
  );
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = groups.filter((group) =>
    matchesModelGroup(group, normalizedQuery),
  );
  const current = selection[kind];
  const selectedGroup =
    filtered.find((group) => group.id === current?.groupId) ?? filtered[0];
  const selectedSpec =
    selectedGroup &&
    ((current?.groupId === selectedGroup.id &&
    current?.query === normalizedQuery
      ? selectedGroup.specs.find((spec) => spec.id === current.specId)
      : undefined) ??
      preferredModelSpec(selectedGroup, normalizedQuery));

  function selectKind(nextKind: ModelKind) {
    setKind(nextKind);
    setQuery("");
    if (nextKind === "video" && videos.status === "idle") void loadVideos();
  }

  function selectModel(groupId: string) {
    setSelection((previous) => ({ ...previous, [kind]: { groupId } }));
  }

  function selectSpec(specId: string) {
    if (!selectedGroup) return;
    const groupId = selectedGroup.id;
    setSelection((previous) => ({
      ...previous,
      [kind]: { groupId, specId, query: normalizedQuery },
    }));
  }

  return (
    <section
      aria-labelledby="generation-models-heading"
      className="min-h-[460px] min-w-0 overflow-hidden rounded-xl border border-border/80 bg-card shadow-subtle"
    >
      <h2 id="generation-models-heading" className="sr-only">
        模型目录
      </h2>

      <div className="flex justify-end border-b border-border/70 px-5 py-3">
        <SegmentedPlatePicker
          aria-label="生成模型类型"
          className="w-fit max-w-full"
          options={[
            { value: "image", label: "图像生成" },
            { value: "video", label: "视频生成" },
          ]}
          value={kind}
          onChange={selectKind}
          size="sm"
        />
      </div>

      <output aria-live="polite" className="sr-only">
        {selectedGroup
          ? `当前${kind === "image" ? "图像" : "视频"}模型：${selectedGroup.name}`
          : ""}
      </output>

      <div className="grid min-h-[400px] min-w-0 lg:grid-cols-[256px_minmax(0,1fr)]">
        <div className="min-w-0 border-b border-border/80 bg-sidebar p-3 lg:border-r lg:border-b-0">
          <ModelList
            kind={kind}
            groups={filtered}
            query={query}
            onQueryChange={setQuery}
            selectedId={selectedGroup?.id}
            onSelect={selectModel}
          />
        </div>

        <div className="min-w-0">
          {directory.status === "loading" ? (
            <p aria-live="polite" className="p-5 text-sm text-muted-foreground">
              正在加载{kind === "image" ? "图像" : "视频"}模型…
            </p>
          ) : directory.status === "error" ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 p-5">
              <p className="min-w-0 flex-1 text-sm text-destructive">
                {directory.error}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  void (kind === "image" ? loadImages() : loadVideos())
                }
              >
                <RefreshCw aria-hidden="true" />
                重试
              </Button>
            </div>
          ) : directory.models.length === 0 ? (
            <p className="p-5 text-sm text-muted-foreground">
              暂无可用{kind === "image" ? "图像" : "视频"}模型。
            </p>
          ) : selectedGroup && selectedSpec ? (
            <>
              <label
                htmlFor="generation-model-choice"
                className="block border-b border-border/70 p-5 text-sm font-medium lg:hidden"
              >
                {kind === "image" ? "图像生成模型" : "视频生成模型"}
                <Select
                  id="generation-model-choice"
                  value={selectedGroup.id}
                  onChange={(event) => selectModel(event.target.value)}
                  className="mt-1.5"
                >
                  {filtered.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </Select>
              </label>
              <ModelDetails
                key={selectedGroup.id}
                kind={kind}
                group={selectedGroup}
                spec={selectedSpec}
                onSelectSpec={selectSpec}
              />
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
