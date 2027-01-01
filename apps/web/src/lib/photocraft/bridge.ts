import { photoCraftHandshakeSchema } from "@zora/shared";

const channel = "zora-photocraft-v1";

type Action =
  | "ready"
  | "theme"
  | "font"
  | "open"
  | "new"
  | "status"
  | "menus"
  | "command"
  | "snapshot"
  | "saved"
  | "psd"
  | "fillSnapshot"
  | "applyFill"
  | "fillFinish"
  | "undo"
  | "redo"
  | "focus";
export type PhotoCraftShortcut = "save" | "new" | "open" | "close";

type Reply = {
  meta: unknown;
  image?: ArrayBuffer;
  project?: ArrayBuffer;
  mask?: ArrayBuffer;
};
type Pending = {
  resolve: (value: Reply) => void;
  reject: (error: Error) => void;
};

export function connectPhotoCraft(
  iframe: HTMLIFrameElement,
  origin: string,
  sessionSeq: number,
  options: {
    dragging?: (dragging: boolean) => void;
    shortcut: (action: PhotoCraftShortcut) => void;
    download: (bytes: ArrayBuffer, name: string, mime: string) => void;
  },
) {
  const frame = iframe.contentWindow;
  if (!frame || new URL(origin).origin !== origin || origin === location.origin)
    throw new Error("PhotoCraft 编辑器安全连接无效。");

  let seq = 0;
  let closed = false;
  let readyResolve: () => void;
  let readyReject: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const pending = new Map<number, Pending>();
  function receive(event: MessageEvent) {
    if (event.source !== frame || event.origin !== origin) return;
    const data = event.data;
    if (data?.channel !== channel || data.sessionSeq !== sessionSeq) return;
    if (data.type === "ready") readyResolve();
    if (data.type === "error") readyReject(new Error(String(data.error)));
    if (
      data.type === "shortcut" &&
      ["save", "new", "open", "close"].includes(data.action)
    )
      options.shortcut(data.action);
    if (
      data.type === "download" &&
      data.bytes instanceof ArrayBuffer &&
      typeof data.filename === "string" &&
      typeof data.mime === "string"
    )
      options.download(data.bytes, data.filename, data.mime);
    if (data.type === "pointer" && typeof data.dragging === "boolean")
      options.dragging?.(data.dragging);
    if (data.type !== "reply") return;
    const waiter = pending.get(data.reqId);
    if (!waiter) return;
    if (data.ok === true)
      waiter.resolve({
        meta: data.meta,
        ...(data.mask instanceof ArrayBuffer ? { mask: data.mask } : {}),
        ...(data.image instanceof ArrayBuffer ? { image: data.image } : {}),
        ...(data.project instanceof ArrayBuffer
          ? { project: data.project }
          : {}),
      });
    else
      waiter.reject(new Error(String(data.error || "PhotoCraft 操作失败。")));
  }

  window.addEventListener("message", receive);
  const readyTimeout = window.setTimeout(
    () => readyReject(new Error("PhotoCraft 启动超时，请检查本地资源包。")),
    30_000,
  );

  async function request(
    action: Action,
    payload?: object,
    bytes?: ArrayBuffer,
  ): Promise<Reply> {
    await ready;
    if (closed) throw new Error("PhotoCraft 会话已关闭。");
    const reqId = ++seq;
    let timeout: number | undefined;
    try {
      return await new Promise<Reply>((resolve, reject) => {
        pending.set(reqId, { resolve, reject });
        timeout = window.setTimeout(
          () => reject(new Error("PhotoCraft 操作超时。")),
          action.startsWith("fill") || action === "applyFill" ? 60_000 : 30_000,
        );
        frame?.postMessage(
          { channel, sessionSeq, reqId, action, payload, bytes },
          origin,
          bytes ? [bytes] : [],
        );
      });
    } finally {
      window.clearTimeout(timeout);
      pending.delete(reqId);
    }
  }

  return {
    request,
    async connect() {
      try {
        const { meta } = await request("ready");
        photoCraftHandshakeSchema.parse(meta);
      } finally {
        window.clearTimeout(readyTimeout);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      window.removeEventListener("message", receive);
      window.clearTimeout(readyTimeout);
      const error = new Error("PhotoCraft 会话已关闭。");
      readyReject(error);
      for (const waiter of pending.values()) waiter.reject(error);
      pending.clear();
      iframe.src = "about:blank";
    },
  };
}

export type PhotoCraftBridge = ReturnType<typeof connectPhotoCraft>;
