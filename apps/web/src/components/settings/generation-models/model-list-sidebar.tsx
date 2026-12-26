"use client";
import type {
  ModelGroup,
  ModelKind,
} from "@/components/settings/generation-model-groups";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProviderModelLogo } from "@/components/ui/motif/provider-model-logo";

export function ModelList({
  kind,
  groups,
  query,
  onQueryChange,
  selectedId,
  onSelect,
}: {
  kind: ModelKind;
  groups: ModelGroup[];
  query: string;
  onQueryChange: (query: string) => void;
  selectedId: string | undefined;
  onSelect: (id: string) => void;
}) {
  return (
    <div>
      <Input
        type="search"
        autoComplete="off"
        name="model-search"
        spellCheck={false}
        data-1p-ignore
        data-lpignore="true"
        aria-label="搜索模型"
        placeholder="搜索家族、模型或供应商…"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
      />
      <p className="px-2 py-2 text-xs text-muted-foreground">
        {groups.length} 个模型家族
      </p>
      {query && groups.length === 0 && (
        <div className="flex flex-wrap items-center gap-2 px-2 text-xs text-muted-foreground">
          <p>未找到匹配的模型</p>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => onQueryChange("")}
          >
            清空搜索
          </Button>
        </div>
      )}
      <ul
        aria-label={kind === "image" ? "图像模型家族" : "视频模型家族"}
        className="hidden space-y-1 lg:block"
      >
        {groups.map((group) => (
          <li key={group.id}>
            <button
              type="button"
              aria-pressed={selectedId === group.id}
              onClick={() => onSelect(group.id)}
              className="relative flex min-h-9 w-full min-w-0 items-center gap-1.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-muted/70"
            >
              {selectedId === group.id && (
                <span
                  aria-hidden="true"
                  className="absolute inset-y-2 left-0 w-[2.5px] rounded-full bg-primary"
                />
              )}
              <ProviderModelLogo
                model={group.iconModel}
                className="size-[18px] shrink-0"
              />
              <span
                className="min-w-0 flex-1 truncate font-medium"
                title={group.name}
              >
                {group.name}
              </span>
              {group.highlights.map((highlight) => (
                <span
                  key={highlight}
                  className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground"
                >
                  {highlight}
                </span>
              ))}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
