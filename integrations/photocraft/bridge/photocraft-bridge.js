// Adapted from the Atelier Canvas PhotoCraft host protocol (MIT).
// https://github.com/zhengxinlan1995-code/Atelier-Canvas
import "/host.js";

const channel = "zora-photocraft-v1";
const params = new URLSearchParams(location.search);
const origin = params.get("hostOrigin");
const sessionSeq = Number(params.get("sessionSeq"));
const parent = window.parent;
const editor = window.atelier;
const actions = new Set([
  "theme",
  "font",
  "open",
  "new",
  "status",
  "menus",
  "command",
  "snapshot",
  "saved",
  "psd",
  "fillSnapshot",
  "applyFill",
  "fillFinish",
  "undo",
  "redo",
  "focus",
]);

function isOrigin(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && url.origin === value;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return false;
  }
}

function send(message, transfer = []) {
  parent.postMessage({ channel, sessionSeq, ...message }, origin, transfer);
}

if (
  parent !== window &&
  isOrigin(origin) &&
  Number.isSafeInteger(sessionSeq) &&
  sessionSeq > 0
) {
  editor.saveFile = async (bytes, filename, mime) => {
    const copy = bytes.slice().buffer;
    send({ type: "download", filename, mime, bytes: copy }, [copy]);
  };

  window.addEventListener(
    "keydown",
    (event) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        !["KeyS", "KeyN", "KeyO", "KeyW"].includes(event.code)
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      const action = { KeyS: "save", KeyN: "new", KeyO: "open", KeyW: "close" }[
        event.code
      ];
      send({ type: "shortcut", action });
    },
    true,
  );

  // All file opens go through the owning Zora session.
  for (const type of ["dragover", "drop"]) {
    window.addEventListener(
      type,
      (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
  }

  let pointerId;
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (!(event.target instanceof HTMLCanvasElement) || !event.isPrimary)
        return;
      pointerId = event.pointerId;
      send({ type: "pointer", dragging: true });
    },
    true,
  );
  function endDrag(event) {
    if (
      pointerId === undefined ||
      (event.type !== "blur" && event.pointerId !== pointerId)
    )
      return;
    pointerId = undefined;
    send({ type: "pointer", dragging: false });
  }
  for (const type of ["pointerup", "pointercancel", "blur"])
    window.addEventListener(type, endDrag, true);

  let fillSnapshot;
  window.addEventListener("message", async (event) => {
    if (event.origin !== origin || event.source !== parent) return;
    const request = event.data;
    if (
      request?.channel !== channel ||
      request.sessionSeq !== sessionSeq ||
      !Number.isSafeInteger(request.reqId)
    )
      return;
    const { action, reqId, payload = {}, bytes } = request;
    try {
      if (action === "ready") {
        await editor.ready;
        send({
          type: "reply",
          reqId,
          ok: true,
          meta: {
            capabilities: {
              protocolVersion: 1,
              documentBridge: true,
              generativeFill: true,
            },
          },
        });
        return;
      }
      if (!actions.has(action)) throw new Error("不支持的 PhotoCraft 操作。");
      let input =
        bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : undefined;
      if (action === "font" && !input && payload.builtin === "NotoSansSC") {
        const response = await fetch("/fonts/NotoSansSC.ttf");
        if (!response.ok) throw new Error("PhotoCraft 离线字体缺失。");
        input = new Uint8Array(await response.arrayBuffer());
      }
      if (action === "theme") {
        const color =
          payload.tokens?.chrome ?? (payload.dark ? "#111111" : "#f5f5f7");
        document.documentElement.style.background = color;
        document.body.style.background = color;
      }
      if (action === "focus") {
        document.querySelector("canvas")?.focus({ preventScroll: true });
        send({ type: "reply", reqId, ok: true, meta: {} });
        return;
      }
      let operation;
      if (action === "fillSnapshot") {
        operation = editor.request(action, payload, input);
        fillSnapshot = {
          id: payload.snapshotRequestId,
          token: operation.then(
            (reply) => reply.fillToken,
            () => undefined,
          ),
        };
      } else if (
        action === "fillFinish" &&
        payload.snapshotRequestId &&
        payload.snapshotRequestId === fillSnapshot?.id
      ) {
        const fillToken = await fillSnapshot.token;
        operation =
          fillToken === undefined ? {} : editor.request(action, { fillToken });
      } else {
        operation = editor.request(action, payload, input);
      }
      const { image, project, mask, ...meta } = await operation;
      if (
        action === "fillFinish" &&
        (!payload.snapshotRequestId ||
          payload.snapshotRequestId === fillSnapshot?.id)
      )
        fillSnapshot = undefined;
      const reply = { type: "reply", reqId, ok: true, meta };
      const transfer = [];
      for (const [key, data] of [
        ["image", image],
        ["project", project],
        ["mask", mask],
      ]) {
        if (!data?.byteLength) continue;
        reply[key] = data.buffer;
        transfer.push(data.buffer);
      }
      send(reply, transfer);
    } catch (error) {
      send({
        type: "reply",
        reqId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  editor.ready.then(
    () => send({ type: "ready" }),
    (error) => send({ type: "error", error: error.message }),
  );
}
