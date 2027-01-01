"use client";

import { useAuth } from "@/lib/auth-context";
import {
  autoRestoreLocalFonts,
  listLocalFonts,
  recentLocalFontIds,
  setAutoRestoreLocalFonts,
} from "@/lib/photocraft/local-fonts";
import { usePhotoCraft } from "@/lib/photocraft/photocraft-context";
import type { SystemFontFamily } from "@zora/shared";
import { Type } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

type PickerFont = SystemFontFamily["faces"][number] & {
  localizedNames: string[];
  ids: string[];
  styles: string[];
};

function pickerFonts(families: SystemFontFamily[]): PickerFont[] {
  return families.flatMap((family) => {
    const collections = new Map<string, typeof family.faces>();
    const separate: PickerFont[] = [];
    for (const face of family.faces) {
      if (face.format === "ttc") {
        const group = collections.get(face.family) ?? [];
        group.push(face);
        collections.set(face.family, group);
      } else {
        separate.push({
          ...face,
          localizedNames: family.localizedNames,
          ids: [face.id],
          styles: [face.style],
        });
      }
    }
    return [
      ...[...collections.values()].map((faces) => {
        const first = faces[0];
        if (!first) throw new Error("Missing TrueType collection face.");
        return {
          ...first,
          localizedNames: family.localizedNames,
          ids: faces.map((face) => face.id),
          styles: [...new Set(faces.map((face) => face.style))],
        };
      }),
      ...separate,
    ];
  });
}

export function PhotoCraftFontPicker() {
  const editor = usePhotoCraft();
  const token = useAuth().session.access_token;
  const session = editor?.session;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [fonts, setFonts] = useState<PickerFont[]>([]);
  const [error, setError] = useState("");
  const [recent, setRecent] = useState<string[]>([]);
  const [tab, setTab] = useState<"all" | "recent" | "loaded">("all");
  const [auto, setAuto] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const restoredSeq = useRef<number | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const portal = useRef<HTMLDivElement>(null);
  const refreshRecent = useCallback(() => setRecent(recentLocalFontIds()), []);

  useEffect(() => {
    setAuto(autoRestoreLocalFonts());
  }, []);
  useEffect(() => {
    if (!session?.ready || !auto || restoredSeq.current === session.seq) return;
    restoredSeq.current = session.seq;
    const sessionSeq = session.seq;
    const ids = new Set(recentLocalFontIds());
    void listLocalFonts(token)
      .then(async (families) => {
        for (const font of families.flatMap((family) =>
          family.faces.map((face) => ({ ...face, family: family.family })),
        )) {
          if (editor?.session?.seq !== sessionSeq) return;
          if (ids.has(font.id))
            await editor.injectLocalFont(font.id, font.family);
        }
        refreshRecent();
      })
      .catch((cause: unknown) =>
        setError(
          cause instanceof Error ? cause.message : "无法恢复常用本机字体。",
        ),
      );
  }, [auto, editor, refreshRecent, session?.ready, session?.seq, token]);
  useEffect(() => {
    if (!open) return;
    let current = true;
    refreshRecent();
    listLocalFonts(token, query, refreshKey > 0)
      .then((families) => {
        if (current) setFonts(pickerFonts(families));
      })
      .catch((cause: unknown) => {
        if (current)
          setError(
            cause instanceof Error ? cause.message : "无法读取本机字体。",
          );
      });
    return () => {
      current = false;
    };
  }, [open, query, refreshKey, refreshRecent, token]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !portal.current?.contains(target) &&
        !trigger.current?.contains(target)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);
  const visible = useMemo(
    () =>
      fonts.filter((font) =>
        tab === "loaded"
          ? font.ids.some((id) => session?.loadedFontIds.has(id))
          : tab === "recent"
            ? font.ids.some((id) => recent.includes(id))
            : true,
      ),
    [fonts, recent, session?.loadedFontIds, tab],
  );
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  if (!editor || !session) return null;
  const inject = async (font: PickerFont) => {
    await editor.injectLocalFont(font.id, font.family, font.ids);
    refreshRecent();
  };
  const restoreRecent = async () => {
    const sessionSeq = session.seq;
    const ids = new Set(recentLocalFontIds());
    for (const font of fonts) {
      const id = font.ids.find((candidate) => ids.has(candidate));
      if (!id || editor.session?.seq !== sessionSeq) continue;
      await editor.injectLocalFont(id, font.family, font.ids);
    }
    refreshRecent();
  };
  return (
    <>
      <span className="mx-1 h-3 w-px bg-foreground/15" aria-hidden="true" />
      <button
        ref={trigger}
        type="button"
        aria-label="本机字体"
        title="本机字体"
        disabled={!session.ready || !!session.filling || !!session.circuitOpen}
        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-foreground hover:bg-foreground/[0.08] focus-visible:outline focus-visible:outline-foreground/50 disabled:opacity-50"
        onClick={(event) => {
          setAnchor(event.currentTarget.getBoundingClientRect());
          setOpen(!open);
          setError("");
        }}
      >
        <Type size={14} />
        本机字体
        {session.loadedFontIds.size > 0 && (
          <span className="text-muted-foreground">
            {session.loadedFontIds.size}
          </span>
        )}
      </button>
      {open &&
        anchor &&
        createPortal(
          <div
            ref={portal}
            data-photocraft-font-portal=""
            className="fixed z-[9990] w-[320px] rounded-lg border border-foreground/[0.12] bg-background p-3 text-foreground shadow-xl"
            style={{
              left: Math.max(8, Math.min(anchor.left, window.innerWidth - 328)),
              top: Math.min(anchor.bottom + 6, window.innerHeight - 420),
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                event.preventDefault();
                setOpen(false);
              }
            }}
          >
            <div className="mb-2 flex items-center justify-between text-sm font-medium">
              <span>本机字体</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => setRefreshKey((value) => value + 1)}
                >
                  刷新
                </button>
                <button
                  type="button"
                  className="text-muted-foreground hover:text-foreground"
                  onClick={() => setOpen(false)}
                >
                  关闭
                </button>
              </div>
            </div>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索中文或英文名"
              className="mb-2 h-8 w-full rounded-md border border-foreground/[0.12] bg-background px-2 text-sm outline-none focus:border-foreground/40"
            />
            <div className="mb-2 flex gap-1 text-xs">
              {(["all", "recent", "loaded"] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  className={`rounded px-2 py-1 text-muted-foreground hover:bg-foreground/[0.08] ${tab === item ? "bg-foreground/[0.08] text-foreground" : ""}`}
                  onClick={() => setTab(item)}
                >
                  {item === "all"
                    ? "全部"
                    : item === "recent"
                      ? "常用"
                      : "已加载"}
                </button>
              ))}
            </div>
            <div className="max-h-60 overflow-y-auto">
              {visible.map((font) => {
                const loaded = font.ids.some((id) =>
                  session.loadedFontIds.has(id),
                );
                const loading = font.ids.some((id) =>
                  session.loadingFontIds.has(id),
                );
                return (
                  <button
                    key={font.id}
                    type="button"
                    disabled={loading || loaded}
                    onClick={() => void inject(font)}
                    className="flex w-full items-center justify-between rounded px-2 py-2 text-left hover:bg-foreground/[0.08] disabled:opacity-50"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm">
                        {font.localizedNames[0] ?? font.family}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {font.family} · {font.format.toUpperCase()}
                        {font.styles.length > 1
                          ? ` · 多字重：${font.styles.join(" / ")}`
                          : ` · ${font.style}`}
                        {font.size > 20 * 1024 * 1024 ? " · 大文件" : ""}
                      </span>
                    </span>
                    <span className="ml-2 text-xs text-muted-foreground">
                      {loaded ? "已载入" : loading ? "载入中" : "载入"}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mt-2 flex items-center justify-between border-t border-foreground/[0.08] pt-2 text-xs text-muted-foreground">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={auto}
                  onChange={(event) => {
                    setAuto(event.target.checked);
                    setAutoRestoreLocalFonts(event.target.checked);
                  }}
                />
                下次打开自动载入常用字体
              </label>
              <button
                type="button"
                className="rounded px-2 py-1 hover:bg-foreground/[0.08]"
                onClick={() => void restoreRecent()}
              >
                载入全部常用
              </button>
            </div>
            {(error || session.fontMessage) && (
              <p role="alert" className="mt-2 text-xs text-muted-foreground">
                {error || session.fontMessage}
              </p>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
