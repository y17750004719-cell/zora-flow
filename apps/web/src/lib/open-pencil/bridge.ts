import {
  type ConnectOptions,
  type OpenPencilFrameElement,
  connectOpenPencil,
} from "@open-pencil/embed";

export const unsafeOpenPencilSave = "目标设计稿会话已变更，已中止自动回写。";

export function assertOpenPencilSaveTarget(
  seq: number,
  activeSeq: number | undefined,
  file: File,
  expectedFileName: string,
) {
  if (seq !== activeSeq || file.name !== expectedFileName)
    throw new Error(unsafeOpenPencilSave);
}

export async function connectOpenPencilDocument(
  frame: OpenPencilFrameElement,
  file: File,
  options: {
    signal: AbortSignal;
    save: NonNullable<ConnectOptions["save"]>;
    edited: (edited: boolean) => void;
    opened: (name: string) => void;
  },
) {
  const editor = await connectOpenPencil(frame, options);
  try {
    options.signal.throwIfAborted();
    editor.on("opened", ({ name }) => options.opened(name));
    editor.on("edited", ({ edited }) => options.edited(edited));
    await editor.open(file, { save: true });
    options.signal.throwIfAborted();
    return editor;
  } catch (error) {
    editor.close();
    throw error;
  }
}
