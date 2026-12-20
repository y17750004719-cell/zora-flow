"use client";

import { assetPreviewUrl } from "@/lib/local-media-url";
import { type MjParams, mjVersion } from "@zora/shared";
import { type DragEvent, type ReactNode, useState } from "react";

import type { ImageReference } from "../types";

type ReferenceKind = "image" | "style" | "consistency";
type ReferenceItem = {
  kind: "asset" | "url" | "code" | "random";
  value: string;
  weight?: number | undefined;
};

const assetKey = (item: {
  kind: string;
  value: string;
  weight?: number | undefined;
}) => `${item.kind}:${item.value}:${item.weight ?? ""}`;
const uniqueReferences = <
  T extends { kind: string; value: string; weight?: number | undefined },
>(
  items: readonly T[],
) =>
  Array.from(
    new Map<string, T>(
      items.map(
        (item) =>
          [`${item.kind}:${item.value}:${item.weight ?? ""}`, item] as const,
      ),
    ).values(),
  );

function secureHttpsUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function uniqueIds(values: readonly string[]) {
  return [...new Set(values)];
}

export function MidjourneyReferences({
  params,
  change,
  incomingReferences,
  manualOnly = false,
}: {
  params: MjParams;
  change(patch: Partial<MjParams>): void;
  incomingReferences: readonly ImageReference[];
  manualOnly?: boolean;
}) {
  const version = mjVersion(params.version, params.customVersion ?? "7");
  const [dragTarget, setDragTarget] = useState<ReferenceKind>();
  const [draggingAssetId, setDraggingAssetId] = useState<string>();
  const [openMenu, setOpenMenu] = useState<string>();
  const [error, setError] = useState("");
  const [styleDraft, setStyleDraft] = useState("");
  const [consistencyDraft, setConsistencyDraft] = useState("");
  const incomingById = new Map(
    incomingReferences.map((item) => [item.assetId, item]),
  );
  const incomingIds = new Set(incomingById.keys());
  const normalizedSrefItems = uniqueReferences(params.srefItems);
  const styleAssetIds = new Set(
    normalizedSrefItems
      .filter((item) => item.kind === "asset")
      .map((item) => item.value),
  );
  const normalizedConsistencyRefs = uniqueReferences(
    params.consistencyRefs,
  ).filter((item) => item.kind !== "asset" || !styleAssetIds.has(item.value));
  const consistencyLimit =
    version.consistency === "oref" ? 1 : version.consistency === "cref" ? 3 : 0;
  const consistencyLabel =
    version.consistency === "oref"
      ? "Omni 主体参考"
      : version.consistency === "cref"
        ? "角色参考"
        : "主体参考";
  const imageIds = uniqueIds([
    ...incomingReferences.map((item) => item.assetId),
    ...params.imageRefs,
  ]).filter(
    (id) =>
      !normalizedSrefItems.some(
        (item) => item.kind === "asset" && item.value === id,
      ) &&
      !normalizedConsistencyRefs.some(
        (item) => item.kind === "asset" && item.value === id,
      ),
  );

  function setFailure(message: string) {
    setError(message);
    setOpenMenu(undefined);
  }

  function moveAsset(id: string, destination: ReferenceKind) {
    const srefItems = normalizedSrefItems.filter(
      (item) => !(item.kind === "asset" && item.value === id),
    );
    const consistencyRefs = normalizedConsistencyRefs.filter(
      (item) => !(item.kind === "asset" && item.value === id),
    );
    const imageRefs = params.imageRefs.filter((value) => value !== id);

    if (destination === "style") {
      if (srefItems.length >= 4)
        return setFailure("风格参考最多支持 4 项，当前已满。");
      srefItems.push({ kind: "asset", value: id });
    }
    if (destination === "consistency") {
      if (!version.consistency)
        return setFailure("当前 Midjourney 版本不支持主体或角色参考。");
      if (consistencyRefs.length >= consistencyLimit)
        return setFailure(
          `当前版本的${consistencyLabel}最多支持 ${consistencyLimit} 项。`,
        );
      consistencyRefs.push({ kind: "asset", value: id });
    }
    if (destination === "image" && !incomingIds.has(id)) imageRefs.push(id);

    const nextImageIds = uniqueIds([
      ...incomingReferences.map((item) => item.assetId),
      ...imageRefs,
    ]).filter(
      (value) =>
        !srefItems.some(
          (item) => item.kind === "asset" && item.value === value,
        ) &&
        !consistencyRefs.some(
          (item) => item.kind === "asset" && item.value === value,
        ),
    );
    if (destination === "image" && nextImageIds.length > 4)
      return setFailure("图片提示最多支持 4 张，请先移出已有图片。");

    change({ imageRefs: uniqueIds(imageRefs), srefItems, consistencyRefs });
    setError("");
    setOpenMenu(undefined);
  }

  function removeAsset(id: string) {
    const imageRefs = params.imageRefs.filter((value) => value !== id);
    const srefItems = normalizedSrefItems.filter(
      (item) => !(item.kind === "asset" && item.value === id),
    );
    const consistencyRefs = normalizedConsistencyRefs.filter(
      (item) => !(item.kind === "asset" && item.value === id),
    );
    change({ imageRefs, srefItems, consistencyRefs });
    setError("");
    setOpenMenu(undefined);
  }

  function onDrop(event: DragEvent<HTMLElement>, destination: ReferenceKind) {
    event.preventDefault();
    setDragTarget(undefined);
    setDraggingAssetId(undefined);
    const id = event.dataTransfer.getData("application/x-zora-mj-asset");
    if (id) moveAsset(id, destination);
  }

  function addManualReference(kind: "style" | "consistency") {
    const value = (kind === "style" ? styleDraft : consistencyDraft).trim();
    if (!value) return;
    if (kind === "style") {
      if (normalizedSrefItems.length >= 4)
        return setError("风格参考最多支持 4 项，当前已满。");
      let item: ReferenceItem;
      if (value.toLowerCase() === "random")
        item = { kind: "random", value: "random" };
      else if (/^\d{1,20}$/.test(value)) item = { kind: "code", value };
      else if (secureHttpsUrl(value)) item = { kind: "url", value };
      else return setError("请输入数字风格码、random 或不含凭据的 HTTPS URL。");
      change({ srefItems: [...normalizedSrefItems, item] });
      setStyleDraft("");
    } else {
      if (!version.consistency)
        return setError("当前 Midjourney 版本不支持主体或角色参考。");
      if (normalizedConsistencyRefs.length >= consistencyLimit)
        return setError(
          `当前版本的${consistencyLabel}最多支持 ${consistencyLimit} 项。`,
        );
      if (!secureHttpsUrl(value))
        return setError("主体或角色参考必须使用不含凭据的 HTTPS URL。");
      change({
        consistencyRefs: [...normalizedConsistencyRefs, { kind: "url", value }],
      });
      setConsistencyDraft("");
    }
    setError("");
  }

  function removeManualReference(kind: "style" | "consistency", key: string) {
    if (kind === "style")
      change({
        srefItems: normalizedSrefItems.filter((item) => assetKey(item) !== key),
      });
    else
      change({
        consistencyRefs: normalizedConsistencyRefs.filter(
          (item) => assetKey(item) !== key,
        ),
      });
  }

  if (manualOnly) {
    return (
      <div className="space-y-4" data-mj-manual-references>
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium">风格码 / URL</legend>
          <div className="flex gap-2">
            <input
              aria-label="添加风格码或 URL"
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-xs"
              placeholder="风格码 / random / HTTPS URL"
              value={styleDraft}
              onChange={(event) => setStyleDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addManualReference("style");
                }
              }}
            />
            <button
              type="button"
              className="rounded-lg border border-border px-3 text-xs hover:bg-muted"
              onClick={() => addManualReference("style")}
            >
              添加
            </button>
          </div>
          <ManualReferenceList
            items={normalizedSrefItems.filter((item) => item.kind !== "asset")}
            label="风格参考"
            onRemove={(item) => removeManualReference("style", assetKey(item))}
          />
        </fieldset>
        <fieldset
          disabled={!version.consistency}
          className="space-y-2 disabled:opacity-55"
        >
          <legend className="text-xs font-medium">
            {consistencyLabel} URL
          </legend>
          <div className="flex gap-2">
            <input
              aria-label="添加主体或角色参考 URL"
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-xs disabled:cursor-not-allowed"
              placeholder={version.consistency ? "HTTPS URL" : "当前版本不支持"}
              value={consistencyDraft}
              onChange={(event) => setConsistencyDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addManualReference("consistency");
                }
              }}
            />
            <button
              type="button"
              className="rounded-lg border border-border px-3 text-xs hover:bg-muted"
              onClick={() => addManualReference("consistency")}
            >
              添加
            </button>
          </div>
          <ManualReferenceList
            items={normalizedConsistencyRefs.filter(
              (item) => item.kind !== "asset",
            )}
            label={consistencyLabel}
            onRemove={(item) =>
              removeManualReference("consistency", assetKey(item))
            }
          />
        </fieldset>
        {!version.consistency && (
          <p className="text-xs text-muted-foreground">
            当前版本不支持主体或角色参考。
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    );
  }

  const rows: Array<{
    kind: ReferenceKind;
    label: string;
    limit: number;
    count: number;
    assets: string[];
  }> = [
    {
      kind: "image",
      label: "图片提示",
      limit: 4,
      count: imageIds.length,
      assets: imageIds,
    },
    {
      kind: "style",
      label: "风格参考",
      limit: 4,
      count: normalizedSrefItems.length,
      assets: uniqueIds(
        normalizedSrefItems
          .filter((item) => item.kind === "asset")
          .map((item) => item.value),
      ),
    },
    {
      kind: "consistency",
      label: consistencyLabel,
      limit: consistencyLimit,
      count: normalizedConsistencyRefs.length,
      assets: uniqueIds(
        normalizedConsistencyRefs
          .filter((item) => item.kind === "asset")
          .map((item) => item.value),
      ),
    },
  ];

  return (
    <section aria-label="参考图分配" className="space-y-2.5">
      <h3 className="text-xs font-medium text-muted-foreground">参考图</h3>
      <p className="text-xs leading-relaxed text-muted-foreground">
        连接画布图片后，拖动缩略图来分配参考用途。
      </p>
      <div className="overflow-visible rounded-lg bg-muted/60 px-3 dark:bg-background/65">
        {rows.map((row, rowIndex) => {
          const disabled = row.kind === "consistency" && !version.consistency;
          return (
            <div
              key={row.kind}
              data-mj-reference-row={row.kind}
              aria-disabled={disabled}
              className={`min-h-12 border-border/80 py-2.5 ${rowIndex > 0 ? "border-t " : ""}${disabled ? "opacity-50 " : ""}`}
              onDragOver={(event) => {
                if (disabled) return;
                event.preventDefault();
                setDragTarget(row.kind);
              }}
              onDragLeave={(event) => {
                if (
                  !event.currentTarget.contains(
                    event.relatedTarget as Node | null,
                  )
                )
                  setDragTarget((current) =>
                    current === row.kind ? undefined : current,
                  );
              }}
              onDrop={(event) => {
                if (!disabled) onDrop(event, row.kind);
                else event.preventDefault();
              }}
            >
              <div className="flex select-none items-center justify-between gap-3">
                <span className="text-xs font-medium">{row.label}</span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {row.count}/{row.limit}
                </span>
              </div>
              {disabled && (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  当前版本不支持主体或角色参考。
                </p>
              )}
              {(row.assets.length > 0 || (draggingAssetId && !disabled)) && (
                <div
                  data-mj-drop-slot={row.kind}
                  data-drop-active={dragTarget === row.kind || undefined}
                  className={`mt-2 flex flex-wrap gap-2 ${row.assets.length === 0 ? "rounded-lg border border-dashed border-border/70 bg-background/30 px-2.5 py-2 text-[11px] text-muted-foreground" : ""} ${dragTarget === row.kind ? "rounded-lg border border-dashed border-foreground/55 bg-foreground/10 ring-1 ring-foreground/15" : ""}`}
                >
                  {row.assets.length === 0 && "拖放到此处以分配参考用途"}
                  {row.assets.map((id, index) => {
                    const incoming = incomingById.get(id);
                    const label = incoming?.label ?? `参考图 ${index + 1}`;
                    const menuKey = `${row.kind}:${id}`;
                    return (
                      <div key={menuKey} className="relative">
                        <button
                          type="button"
                          draggable={!disabled}
                          aria-label={`${row.label}中的${label}选项`}
                          aria-haspopup="menu"
                          aria-expanded={openMenu === menuKey}
                          className="size-10 overflow-hidden rounded-md border border-border bg-background focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                          onClick={() =>
                            setOpenMenu((current) =>
                              current === menuKey ? undefined : menuKey,
                            )
                          }
                          onDragStart={(event) => {
                            setDraggingAssetId(id);
                            event.dataTransfer.setData(
                              "application/x-zora-mj-asset",
                              id,
                            );
                            event.dataTransfer.effectAllowed = "move";
                          }}
                          onDragEnd={() => {
                            setDraggingAssetId(undefined);
                            setDragTarget(undefined);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") setOpenMenu(undefined);
                          }}
                        >
                          <img
                            alt={label}
                            draggable={false}
                            className="size-full object-cover"
                            src={incoming?.imageUrl ?? assetPreviewUrl(id, 256)}
                          />
                        </button>
                        {openMenu === menuKey && (
                          <div
                            role="menu"
                            aria-label={`${label}分配操作`}
                            className="absolute left-0 top-full z-10 mt-1 grid min-w-40 gap-1 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-card"
                          >
                            {row.kind !== "image" && (
                              <MenuAction
                                onClick={() => moveAsset(id, "image")}
                              >
                                {incomingIds.has(id)
                                  ? "取消分配（回落到图片提示）"
                                  : "移至图片提示"}
                              </MenuAction>
                            )}
                            {row.kind !== "style" && (
                              <MenuAction
                                onClick={() => moveAsset(id, "style")}
                              >
                                移至风格参考
                              </MenuAction>
                            )}
                            {row.kind !== "consistency" &&
                              version.consistency && (
                                <MenuAction
                                  onClick={() => moveAsset(id, "consistency")}
                                >
                                  移至{consistencyLabel}
                                </MenuAction>
                              )}
                            {!incomingIds.has(id) && (
                              <MenuAction onClick={() => removeAsset(id)}>
                                移除引用
                              </MenuAction>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}

function MenuAction({
  children,
  onClick,
}: { children: ReactNode; onClick(): void }) {
  return (
    <button
      type="button"
      role="menuitem"
      className="rounded px-2 py-1.5 text-left text-xs hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function ManualReferenceList({
  items,
  label,
  onRemove,
}: {
  items: readonly ReferenceItem[];
  label: string;
  onRemove(item: ReferenceItem): void;
}) {
  if (!items.length) return null;
  return (
    <ul className="space-y-1">
      {items.map((item) => (
        <li
          key={assetKey(item)}
          className="flex min-w-0 items-center gap-2 text-xs"
        >
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {item.value}
          </span>
          <button
            type="button"
            aria-label={`移除${label} ${item.value}`}
            className="rounded px-1.5 py-1 hover:bg-muted"
            onClick={() => onRemove(item)}
          >
            移除
          </button>
        </li>
      ))}
    </ul>
  );
}
