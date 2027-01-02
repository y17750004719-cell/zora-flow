"use client";

import { useToast } from "@/components/toast";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  type PhotoCraftShortcut,
  connectPhotoCraft,
} from "@/lib/photocraft/bridge";
import {
  downloadPhotoCraft,
  usePhotoCraft,
} from "@/lib/photocraft/photocraft-context";
import { ArrowLeft, Menu, X } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useRef, useState } from "react";
import { PhotoCraftFillBar } from "./photocraft-fill-bar";
import { PhotoCraftFillProgress } from "./photocraft-fill-progress";
import { PhotoCraftFontPicker } from "./photocraft-font-picker";

const button =
  "inline-flex size-7 items-center justify-center rounded-md text-foreground hover:bg-foreground/[0.08] focus-visible:outline focus-visible:outline-foreground/50 disabled:opacity-50";
const itemClass =
  "focus:bg-foreground/[0.08] focus:text-foreground focus:**:text-foreground! data-open:bg-foreground/[0.08] data-open:text-foreground data-popup-open:bg-foreground/[0.08] data-popup-open:text-foreground";
const palette = (dark: boolean) => ({
  dark,
  language: "zh-hans",
  tokens: dark
    ? {
        chrome: "#111111",
        dock: "#161616",
        card: "#1a1a1a",
        canvas: "#111111",
        field: "#202020",
        card_border: "#2a2a2a",
        text: "#ececec",
        text_dim: "#a0a0a0",
        text_faint: "#6b6b6b",
        icon: "#c8c8c8",
        separator: "#262626",
        hover: "#262626",
        pressed: "#303030",
        accent: "#d4d4d4",
        radius: 12,
      }
    : {
        chrome: "#f5f5f7",
        dock: "#ececef",
        card: "#ffffff",
        canvas: "#e8e8ec",
        field: "#f0f0f3",
        card_border: "#d6d6dc",
        text: "#1c1c1e",
        text_dim: "#636366",
        text_faint: "#8e8e93",
        icon: "#3a3a3c",
        separator: "#d8d8de",
        hover: "#e4e4e9",
        pressed: "#d4d4dc",
        accent: "#1c1c1e",
        radius: 12,
      },
});

type MenuItem = {
  id?: string;
  label?: string;
  separator?: boolean;
  enabled?: boolean;
  checked?: boolean;
  shortcut?: string;
  children?: MenuItem[];
};

const commandShortcuts: Record<string, PhotoCraftShortcut> = {
  "file.save": "save",
  "file.open": "open",
  "file.new": "new",
  "file.close": "close",
};

function PhotoCraftFrame({
  seq,
  url,
  origin,
}: { seq: number; url: string; origin: string }) {
  const editor = usePhotoCraft();
  const { resolvedTheme } = useTheme();
  const report = useToast(true)?.error;
  const dark = resolvedTheme === "dark";
  const localFrame = useRef<HTMLIFrameElement>(null);
  const frame = editor?.frame ?? localFrame;
  const file = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [menus, setMenus] = useState<MenuItem[]>([]);
  const bridge = useRef<ReturnType<typeof connectPhotoCraft> | null>(null);
  const attach = editor?.attach;
  const refresh = editor?.refresh;
  const session = editor?.session;
  const filling = !!session?.filling;
  const inProject = !!session?.binding;
  const reportError = (error: unknown) =>
    report?.(error instanceof Error ? error.message : "PhotoCraft 操作失败。");

  const onShortcut = useRef<(action: PhotoCraftShortcut) => void>(() => {});
  const shortcut = (action: PhotoCraftShortcut) => {
    if (action === "save") void editor?.save();
    if (action === "close") void editor?.close();
    if (action === "new" && !inProject)
      void editor?.open({ newDocument: true });
    if (action === "open" && !inProject) file.current?.click();
  };
  onShortcut.current = shortcut;
  const darkRef = useRef(dark);
  darkRef.current = dark;
  useEffect(() => {
    if (!frame.current || !attach || !refresh) return;
    const iframe = frame.current;
    const connection = connectPhotoCraft(iframe, origin, seq, {
      shortcut: (action) => onShortcut.current(action),
      download: downloadPhotoCraft,
      dragging: setDragging,
    });
    bridge.current = connection;
    iframe.src = url;
    void attach(seq, connection, palette(darkRef.current));
    let polling = false;
    const timer = window.setInterval(() => {
      if (polling) return;
      polling = true;
      void refresh(seq, connection).finally(() => {
        polling = false;
      });
    }, 150);
    return () => {
      window.clearInterval(timer);
      bridge.current = null;
      connection.close();
    };
  }, [attach, frame, origin, refresh, seq, url]);

  useEffect(() => {
    const connection = bridge.current;
    if (session?.ready && connection) {
      frame.current?.focus({ preventScroll: true });
    }
  }, [frame, session?.ready]);

  useEffect(() => {
    const connection = bridge.current;
    if (!session?.ready || filling || !connection) return;
    void connection.request("theme", palette(dark)).catch((error: unknown) => {
      if (bridge.current === connection)
        report?.(
          error instanceof Error ? error.message : "PhotoCraft 主题更新失败。",
        );
    });
  }, [dark, report, session?.ready, filling]);

  async function exportProject() {
    if (session?.filling) return;
    const reply = await bridge.current?.request("snapshot");
    if (!reply?.project) throw new Error("无法导出 PhotoCraft 工程。");
    downloadPhotoCraft(
      reply.project,
      `${(session?.document?.title ?? session?.binding?.title ?? "PhotoCraft").replace(/\.[^.]+$/, "")}.pcraft`,
      "application/x-photocraft-project",
    );
  }

  async function exportPsd() {
    if (session?.filling) return;
    const reply = await bridge.current?.request("psd");
    if (!reply?.image) throw new Error("PhotoCraft 未能导出 PSD。");
    downloadPhotoCraft(
      reply.image,
      `${(session?.document?.title ?? session?.binding?.title ?? "PhotoCraft").replace(/\.[^.]+$/, "")}.psd`,
      "image/vnd.adobe.photoshop",
    );
  }

  async function command(id: string) {
    if (session?.filling) return;
    if (id === "undo" || id === "redo") {
      const connection = bridge.current;
      if (connection) {
        await connection.request(id);
        await refresh?.(seq, connection);
      }
      return;
    }
    const action = commandShortcuts[id];
    if (action) shortcut(action);
    else {
      await bridge.current?.request("command", { id });
      if (bridge.current) await refresh?.(seq, bridge.current);
    }
  }

  function menuItems(items: MenuItem[]) {
    return items.map((item, index): React.ReactNode => {
      const key = item.id ?? `${item.label}-${index}`;
      if (item.separator) return <DropdownMenuSeparator key={key} />;
      if (item.children)
        return (
          <DropdownMenuSub key={key}>
            <DropdownMenuSubTrigger className={itemClass}>
              {item.label}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-[70vh] overflow-y-auto">
              {menuItems(item.children)}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        );
      const id = item.id;
      if (
        !id ||
        /generative|applyFill|fillSnapshot/i.test(id) ||
        item.label?.includes("生成式填充")
      )
        return null;
      const blocked =
        id.startsWith("window.document.") ||
        (id.startsWith("file.") &&
          /open|new|close|save|revert/i.test(id) &&
          !Object.hasOwn(commandShortcuts, id)) ||
        (inProject && (id === "file.open" || id === "file.new"));
      return (
        <DropdownMenuItem
          key={key}
          disabled={item.enabled === false || blocked}
          className={itemClass}
          onClick={() => void command(id).catch(reportError)}
        >
          <span>
            {item.checked ? "✓ " : ""}
            {item.label}
          </span>
          {item.shortcut && (
            <span className="ml-auto pl-4 text-xs text-muted-foreground">
              {item.shortcut}
            </span>
          )}
        </DropdownMenuItem>
      );
    });
  }

  return (
    <>
      <PhotoCraftBar>
        <DropdownMenu
          onOpenChange={(isOpen) => {
            if (!isOpen || !bridge.current) return;
            void bridge.current
              .request("menus")
              .then(({ meta }) => {
                if (
                  !meta ||
                  typeof meta !== "object" ||
                  !("menus" in meta) ||
                  !Array.isArray(meta.menus)
                )
                  throw new Error("PhotoCraft 菜单数据无效。");
                setMenus(meta.menus);
              })
              .catch(reportError);
          }}
        >
          <DropdownMenuTrigger
            aria-label="PhotoCraft 菜单"
            title="PhotoCraft 菜单"
            disabled={!session?.ready || !!session.filling}
            className={button}
          >
            <Menu size={15} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-40">
            {menus.map((item, i) => (
              <DropdownMenuSub key={item.id ?? i}>
                <DropdownMenuSubTrigger className={itemClass}>
                  {item.label}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-[70vh] overflow-y-auto">
                  {item.label === "文件" && (
                    <>
                      <DropdownMenuItem
                        className={itemClass}
                        onClick={() => void exportProject().catch(reportError)}
                      >
                        导出 .pcraft
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className={itemClass}
                        onClick={() => void exportPsd().catch(reportError)}
                      >
                        导出 PSD
                      </DropdownMenuItem>
                    </>
                  )}
                  {menuItems(item.children ?? [])}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <PhotoCraftFontPicker />
      </PhotoCraftBar>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <iframe
          ref={frame}
          title="PhotoCraft"
          sandbox="allow-scripts allow-same-origin allow-downloads"
          allow={`clipboard-read ${origin}; clipboard-write ${origin}; focus-without-user-activation ${origin}`}
          referrerPolicy="no-referrer"
          className="block size-full border-0"
        />
        {session?.ready && (
          <PhotoCraftFillBar
            selection={session.selection ?? null}
            hidden={
              dragging ||
              !!session.filling ||
              session.saving ||
              !!session.circuitOpen
            }
            feedback={session.fillMessage}
            canUndo={session.canUndo}
            canRedo={session.canRedo}
            onCommand={(id) => void command(id).catch(reportError)}
            onSubmit={(options, references) =>
              frame.current && editor
                ? editor.fillSelection(frame.current, options, references)
                : Promise.resolve(false)
            }
            onSettings={() => {
              void editor?.close().then((closed) => {
                if (closed) window.location.assign("/settings?tab=providers");
              });
            }}
          />
        )}
        {session?.filling && session.selection && (
          <PhotoCraftFillProgress
            selection={session.selection}
            progress={session.filling}
            onCancel={() => void editor?.cancelFill()}
          />
        )}
      </div>
      {!session?.ready && (
        <output className="absolute inset-x-0 bottom-0 top-8 grid place-items-center bg-background text-sm">
          正在加载 PhotoCraft…
        </output>
      )}
      <input
        ref={file}
        aria-label="打开 PhotoCraft 文件"
        type="file"
        accept="image/png,image/jpeg,image/webp,.pcraft,.psd"
        className="hidden"
        onChange={(event) => {
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (selected) void editor?.open({ file: selected });
        }}
      />
    </>
  );
}

function PhotoCraftBar({ children }: { children?: React.ReactNode }) {
  const editor = usePhotoCraft();
  const session = editor?.session;
  const title =
    session?.document?.title ??
    session?.binding?.title ??
    session?.entry.file?.name ??
    "PhotoCraft";
  return (
    <div className="flex h-8 shrink-0 items-center gap-1 border-b border-foreground/[0.09] bg-background px-2">
      <button
        type="button"
        className={button}
        title="返回画布"
        aria-label="返回画布"
        disabled={session?.saving}
        onClick={() => void editor?.close()}
      >
        <ArrowLeft size={15} />
      </button>
      <button
        type="button"
        className={button}
        title="关闭编辑器并释放内存"
        aria-label="关闭编辑器并释放内存"
        disabled={session?.saving}
        onClick={() => void editor?.close()}
      >
        <X size={14} />
      </button>
      {children}
      <span
        className="truncate px-1 text-xs text-muted-foreground"
        title={title}
      >
        {title}
      </span>
      {session?.document && (
        <span className="shrink-0 text-xs text-muted-foreground">
          v{session.document.revision}
        </span>
      )}
      {session?.dirty && (
        <span
          role="img"
          aria-label="未保存"
          className="size-1.5 shrink-0 rounded-full bg-foreground/50"
        />
      )}
      {session?.saving && (
        <output className="shrink-0 text-xs text-muted-foreground">
          保存中…
        </output>
      )}
      {session?.url && session.error && (
        <span
          role="alert"
          className="truncate px-2 text-xs"
          title={session.error}
        >
          {session.error}
        </span>
      )}
    </div>
  );
}

export function PhotoCraftHost() {
  const session = usePhotoCraft()?.session;
  if (!session) return null;
  return (
    <section
      aria-label="PhotoCraft 编辑器"
      data-editor-overlay="open"
      data-photocraft-host=""
      className="absolute inset-0 z-[36] flex flex-col bg-background"
    >
      {session.url && session.origin ? (
        <PhotoCraftFrame
          key={session.seq}
          seq={session.seq}
          url={session.url}
          origin={session.origin}
        />
      ) : (
        <>
          <PhotoCraftBar />
          <p role="alert" className="m-auto p-6 text-sm">
            {session.error}
          </p>
        </>
      )}
    </section>
  );
}
