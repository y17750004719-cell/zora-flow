import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StreamEvent } from "@zora/shared";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import {
  agySessionDirectory,
  createAgyNativeImages,
} from "../../../../apps/server/src/agent/runners/acp/native-images.js";

it("isolates session directories and rejects a symlinked slot parent", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "agy-slot-")));
  try {
    expect(await agySessionDirectory(root, "a")).not.toBe(
      await agySessionDirectory(root, "b"),
    );
    await rm(join(root, "tmp"), { recursive: true });
    await symlink(tmpdir(), join(root, "tmp"));
    await expect(agySessionDirectory(root, "a")).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("deduplicates ACP and owned brain pixels and waits for ingestion", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "agy-capture-")));
  try {
    const slot = await agySessionDirectory(root, "session");
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ingest = vi.fn(async () => {
      await blocked;
      return { canvasNodeId: "node" };
    });
    const events: StreamEvent[] = [];
    const capture = await createAgyNativeImages({
      slot,
      runId: "run",
      signal: new AbortController().signal,
      allowed: true,
      ingest,
      emit: (event) => events.push(event),
    });
    const dir = join(slot, "brain", "conv");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "new.png"), png);
    capture.handle({
      sessionUpdate: "tool_call",
      toolCallId: "t",
      title: "image-generator",
    });
    capture.handle({
      sessionUpdate: "tool_call_update",
      toolCallId: "t",
      content: [
        { type: "content", content: { type: "text", text: `${dir}/new.png` } },
        {
          type: "content",
          content: {
            type: "image",
            mimeType: "image/png",
            data: png.toString("base64"),
          },
        },
      ],
    });
    let settled = false;
    const finish = capture.settle().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    release();
    await finish;
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.type === "canvas.sync")).toBe(true);
    expect(events.filter((e) => e.type === "tool.started").length).toBe(
      events.filter((e) => e.type === "tool.completed").length,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("captures two native images with distinct complete lifecycles and prompt metadata", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "agy-multi-")));
  try {
    const slot = await agySessionDirectory(root, "session");
    const images = await Promise.all(
      ["red", "blue"].map((background) =>
        sharp({ create: { width: 2, height: 2, channels: 3, background } })
          .png()
          .toBuffer(),
      ),
    );
    const events: StreamEvent[] = [];
    const capture = await createAgyNativeImages({
      slot,
      runId: "run",
      signal: new AbortController().signal,
      allowed: true,
      ingest: async (_id, _image, title, source) => ({ title, source }),
      emit: (event) => events.push(event),
    });
    expect(
      capture.handle({
        sessionUpdate: "tool_call",
        toolCallId: "subagent",
        name: "invoke_subagent",
        rawInput: { tool: "image-generator", prompt: "a red kite" },
      }),
    ).toBe(true);
    expect(
      events.filter((event) => event.type === "tool.started"),
    ).toHaveLength(1);
    capture.handle({
      sessionUpdate: "tool_call_update",
      toolCallId: "subagent",
      content: images.map((image) => ({
        type: "content",
        content: {
          type: "image",
          mimeType: "image/png",
          data: image.toString("base64"),
        },
      })),
    });
    await capture.settle();
    const started = events.filter((event) => event.type === "tool.started");
    const completed = events.filter((event) => event.type === "tool.completed");
    expect(started).toHaveLength(2);
    expect(completed).toHaveLength(2);
    expect(
      new Set([...started, ...completed].map((event) => event.toolCallId)),
    ).toEqual(new Set(["agy-call-subagent", "agy-image-1"]));
    expect(started[0]).toMatchObject({ input: { title: "a red kite" } });
    expect(completed[0]).toMatchObject({
      output: { source: "Antigravity CLI" },
    });
    expect(completed[1]).toMatchObject({
      output: { source: "Antigravity CLI" },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects locked native output without ingestion", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "agy-deny-")));
  try {
    const slot = await agySessionDirectory(root, "session");
    const events: StreamEvent[] = [];
    const ingest = vi.fn();
    const capture = await createAgyNativeImages({
      slot,
      runId: "run",
      signal: new AbortController().signal,
      allowed: false,
      ingest,
      emit: (event) => events.push(event),
    });
    capture.handle({
      sessionUpdate: "tool_call_update",
      toolCallId: "x",
      content: [
        {
          type: "content",
          content: { type: "image", mimeType: "image/png", data: "YWJj" },
        },
      ],
    });
    await capture.settle();
    expect(ingest).not.toHaveBeenCalled();
    expect(JSON.stringify(events)).toContain("已锁定其他图片模型");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects malformed, mismatched, and interrupted image data", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "agy-invalid-")));
  try {
    const slot = await agySessionDirectory(root, "session");
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const events: StreamEvent[] = [];
    const ingest = vi.fn(async () => ({}));
    const controller = new AbortController();
    const capture = await createAgyNativeImages({
      slot,
      runId: "run",
      signal: controller.signal,
      allowed: true,
      ingest,
      emit: (event) => events.push(event),
    });
    capture.handle({
      sessionUpdate: "tool_call_update",
      toolCallId: "x",
      content: [
        {
          type: "content",
          content: {
            type: "image",
            mimeType: "image/jpeg",
            data: png.toString("base64"),
          },
        },
        {
          type: "content",
          content: { type: "image", mimeType: "image/png", data: "not-base64" },
        },
      ],
    });
    await capture.settle();
    expect(ingest).not.toHaveBeenCalled();
    expect(
      events.filter((event) => event.type === "tool.completed"),
    ).toHaveLength(2);
    const interrupted = await createAgyNativeImages({
      slot,
      runId: "run2",
      signal: controller.signal,
      allowed: true,
      ingest,
      emit: (event) => events.push(event),
    });
    interrupted.handle({
      sessionUpdate: "tool_call",
      toolCallId: "x",
      title: "image-generator",
    });
    controller.abort();
    await interrupted.settle();
    expect(JSON.stringify(events)).toContain("图片生成已取消");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("does not ingest old files or symlinked brain entries", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "agy-snapshot-")));
  try {
    const slot = await agySessionDirectory(root, "session");
    const dir = join(slot, "brain", "conv");
    await mkdir(dir, { recursive: true });
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    await writeFile(join(dir, "old.png"), png);
    const ingest = vi.fn(async () => ({}));
    const capture = await createAgyNativeImages({
      slot,
      runId: "run",
      signal: new AbortController().signal,
      allowed: true,
      ingest,
      emit: () => {},
    });
    await symlink(join(dir, "old.png"), join(dir, "link.png"));
    capture.handle({
      sessionUpdate: "tool_call",
      toolCallId: "x",
      title: "image-generator",
    });
    capture.handle({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `${dir}/old.png ${dir}/link.png` },
    });
    await capture.settle();
    expect(ingest).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
