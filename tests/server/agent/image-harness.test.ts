import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AIMessage,
  AIMessageChunk,
  type BaseMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { ChatGenerationChunk } from "@langchain/core/outputs";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { InMemoryStore, MemorySaver } from "@langchain/langgraph";
import {
  type ImageGenerationPreference,
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
  type StreamEvent,
} from "@zora/shared";
import { StateBackend } from "deepagents";
import { tool } from "langchain";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import {
  activeCreativeTask,
  creativeTaskLedgerSchema,
} from "../../../apps/server/src/agent/creative-ledger.js";
import { createLoomicDeepAgent } from "../../../apps/server/src/agent/deep-agent.js";
import { createImageHarness } from "../../../apps/server/src/agent/image-harness.js";
import { createImageVision } from "../../../apps/server/src/agent/image-vision.js";
import { buildUserMessage } from "../../../apps/server/src/agent/runtime.js";
import { adaptDeepAgentStream } from "../../../apps/server/src/agent/stream-adapter.js";
import type { SubmitImageJobFn } from "../../../apps/server/src/agent/tools/image-generate.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { insertRecord } from "../../../apps/server/src/database/records.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { writeLocalAsset } from "../../../apps/server/src/features/uploads/upload-service.js";
import {
  clearProviders,
  registerImageProvider,
} from "../../../apps/server/src/generation/providers/registry.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";

const roots: string[] = [];
const prompt = `模特不戴眼镜。保留手部暖光。 ${"Detailed product photography with measured proportions, relaxed fingers and visible natural textures. ".repeat(23)} ORIGINAL PROMPT END.`;
const criticAnswer = {
  verdict: "major_issues",
  passedChecks: ["光影自然"],
  objectiveIssues: ["手部比例偏大"],
  suggestedTweaks: ["缩小手部"],
  recommendedInputRoute: "original_refs_retry",
};
class ReplayModel extends FakeListChatModel {
  calls: { messages: BaseMessage[]; tools: string[] }[] = [];
  replies: ((messages: BaseMessage[]) => AIMessage)[] = [];
  available: string[] = [];
  criticCalls = 0;
  criticMessages: BaseMessage[][] = [];
  summaryCalls = 0;
  constructor(private readonly vision: boolean) {
    super({ responses: [] });
  }
  override get profile() {
    return { imageInputs: this.vision };
  }
  override bindTools(tools: Parameters<FakeListChatModel["bindTools"]>[0]) {
    this.available = tools.map(({ name }) => String(name));
    return this.withConfig({});
  }
  override async _generate(messages: BaseMessage[]) {
    let message: AIMessage;
    const first = messages[0]?.text ?? "";
    if (first.startsWith("You are an independent visual evaluator")) {
      this.criticCalls++;
      this.criticMessages.push(messages);
      message = new AIMessage({
        content: JSON.stringify(criticAnswer),
        response_metadata: {
          usage: { input_tokens: 70, output_tokens: 10, total_tokens: 80 },
        },
      });
    } else if (first.startsWith("请总结")) {
      this.summaryCalls++;
      message = new AIMessage("已压缩对话。");
    } else {
      this.calls.push({ messages, tools: [...this.available] });
      message =
        this.replies.shift()?.(messages) ?? new AIMessage("本轮已处理。");
    }
    return { generations: [{ message, text: message.text }] };
  }
  override async *_streamResponseChunks(messages: BaseMessage[]) {
    const result = await this._generate(messages);
    const reply = result.generations[0]?.message;
    if (!reply) throw new Error("Missing replay response");
    yield new ChatGenerationChunk({
      message: new AIMessageChunk({
        content: reply.text,
        ...(reply.tool_calls ? { tool_calls: reply.tool_calls } : {}),
        response_metadata: reply.response_metadata,
      }),
      text: reply.text,
    });
  }
}

function toolReply(
  ...calls: { name: string; id: string; args: Record<string, unknown> }[]
): ReplayModel["replies"][number] {
  return () => new AIMessage({ content: "", tool_calls: calls });
}
function generate(
  id: string,
  inputImages: string[] = [],
  overrides: Record<string, unknown> = {},
) {
  return {
    name: "generate_image",
    id,
    args: { title: id, prompt, inputImages, ...overrides },
  };
}
function requestText(messages: BaseMessage[]) {
  return messages
    .filter(
      (item) =>
        item.additional_kwargs.zora_request_only === true ||
        item.additional_kwargs.loomic_request_only === true,
    )
    .map((item) => item.text)
    .join("\n");
}
function hasPixels(messages: BaseMessage[]) {
  return messages.some(
    ({ content }) =>
      Array.isArray(content) &&
      content.some(({ type }) => type === "image_url" || type === "image"),
  );
}
function expectToolResult(messages: BaseMessage[], errorCode: string) {
  const result = messages
    .filter(ToolMessage.isInstance)
    .reverse()
    .find((item) => item.name === "generate_image");
  expect(JSON.parse(String(result?.content))).toMatchObject({ errorCode });
  return JSON.parse(String(result?.content));
}

afterEach(async () => {
  clearProviders();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) {
    closeSqlite(root);
    await rm(root, { force: true, recursive: true });
  }
});

async function fixture(
  options: { vision?: boolean; preference?: ImageGenerationPreference } = {},
) {
  registerImageProvider({
    name: "harness",
    models: [
      {
        id: "test-image",
        displayName: "Test image",
        description: "Replay model",

        imageCapabilities: {
          aspectRatios: ["1:1", "4:3", "16:9"],
          inputModes: ["text-to-image", "image-to-image"],
          outputFormats: ["png", "gif"],
          qualities: [],
          resolutions: [],
          maxOutputs: 1,
          maxInputImages: 8,
          gif: {
            modes: ["image-to-image"],
            frameCountRange: [1, 8],
            minFrameDurationMs: 80,
          },
        },
      },
    ],
    generate: vi.fn(),
  });
  const root = await mkdtemp(join(tmpdir(), "zora-harness-"));
  roots.push(root);
  const data = await sharp({
    create: { width: 2400, height: 1792, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();
  const uri = `data:image/png;base64,${data.toString("base64")}`;
  const storage = join(root, "storage");
  const client = createLocalClient({
    dataRoot: root,
    localStorageRoot: storage,
    port: 3001,
  });
  await client.operation("bootstrap_local_viewer");
  const created = await client.operation("create_project_with_canvas_local", {
    p_user_id: LOCAL_USER_ID,
    p_workspace_id: LOCAL_WORKSPACE_ID,
    p_name: "Harness",
    p_slug: "harness",
    p_description: "",
    p_canvas_name: "Canvas",
  });
  const { project, canvas } = created.data as {
    project: { id: string };
    canvas: { id: string };
  };
  const path = `${LOCAL_WORKSPACE_ID}/${project.id}/reference.png`;
  await writeLocalAsset(storage, "project-assets", path, data);
  const outputPath = `${LOCAL_WORKSPACE_ID}/${project.id}/output.png`;
  await writeLocalAsset(storage, "project-assets", outputPath, data);
  const sessionId = "session-harness";
  const threadId = "thread-harness";
  const refs = [1, 2, 3, 4].map((n) => `reference-${n}`);
  const rows = await client.database.transaction((state) => {
    insertRecord(state, "chat_sessions", {
      id: sessionId,
      canvas_id: canvas.id,
      thread_id: threadId,
    });
    insertRecord(state, "asset_objects", {
      id: refs[0],
      workspace_id: LOCAL_WORKSPACE_ID,
      project_id: project.id,
      bucket: "project-assets",
      object_path: path,
    });
    const asset = insertRecord(state, "asset_objects", {
      id: "generated-photo",
      workspace_id: LOCAL_WORKSPACE_ID,
      project_id: project.id,
      bucket: "project-assets",
      object_path: outputPath,
    });
    const assets = refs.map((id) => ({
      type: "image",
      assetId: id,
      url: `oss://project-assets/${path}`,
    }));
    insertRecord(state, "chat_messages", {
      session_id: sessionId,
      role: "user",
      content: "original photos",
      content_blocks: assets,
    });
    return { assetId: String(asset.id) };
  });
  const model = new ReplayModel(options.vision ?? false);
  const checkpointer = new MemorySaver();
  const store = new InMemoryStore();
  const submit = vi
    .fn<SubmitImageJobFn>()
    .mockImplementation(async (_request) => ({
      jobId: `image-job-${submit.mock.calls.length}`,
      assetId: rows.assetId,
      imageUrl: "https://example.com/generated.png",
      width: 2400,
      height: 1792,
    }));
  const agent = createLoomicDeepAgent({
    env: { ...loadServerEnv({}, {}), localStorageRoot: storage },
    backendResult: { factory: (runtime) => new StateBackend(runtime) },
    model,
    checkpointer,
    store,
    createUserClient: () => client,
    submitImageJob: submit,
    mediaPreferences: { imageGenerationPreference: options.preference },
  });
  const base = {
    access_token: "local",
    user_id: LOCAL_USER_ID,
    session_id: sessionId,
    thread_id: threadId,
    canvas_id: canvas.id,
  };
  let runId = 0;
  const snapshots = async () => {
    const item = await store.get(
      ["threads", threadId, "creative-ledger"],
      "v1",
    );
    return creativeTaskLedgerSchema.parse(item?.value);
  };
  return {
    model,
    submit,
    refs,
    uri,
    assetId: rows.assetId,
    snapshots,
    async addCanvasReference() {
      const assetId = "unrelated-canvas-image";
      const objectPath = `${LOCAL_WORKSPACE_ID}/${project.id}/canvas.png`;
      await writeLocalAsset(storage, "project-assets", objectPath, data);
      await client.database.transaction((state) => {
        insertRecord(state, "asset_objects", {
          id: assetId,
          workspace_id: LOCAL_WORKSPACE_ID,
          project_id: project.id,
          bucket: "project-assets",
          object_path: objectPath,
        });
      });
      const result = await client
        .from("canvases")
        .update({
          content: {
            format: "loomic-workflow",
            version: 1,
            nodes: [
              {
                id: "canvas-reference-node",
                type: "image-input",
                position: { x: 0, y: 0 },
                data: { label: "Canvas reference", assetId },
              },
            ],
            edges: [],
            viewport: { x: 0, y: 0, zoom: 1 },
          },
        })
        .eq("id", canvas.id);
      expect(result.error).toBeNull();
      return `asset:${assetId}`;
    },
    checkpoint: () => checkpointer.getTuple({ configurable: base }),
    urls: (items = refs) => Object.fromEntries(items.map((id) => [id, uri])),
    async jobSucceeded(id: string, assetId: string) {
      await client.database.transaction((state) => {
        insertRecord(state, "background_jobs", {
          id,
          session_id: sessionId,
          thread_id: threadId,
          status: "succeeded",
          queue_name: "media",
          job_type: "image_generation",
          workspace_id: LOCAL_WORKSPACE_ID,
          project_id: project.id,
          canvas_id: canvas.id,
          created_by: LOCAL_USER_ID,
          result: { asset_id: assetId, height: 768, width: 1024 },
        });
      });
    },
    async turn(
      text: string,
      replies: ReplayModel["replies"],
      attachments: Record<string, string> = {},
      orderedAttachments?: Array<{ assetId: string; dataUri: string }>,
    ) {
      const ids = Object.keys(attachments);
      const enriched = orderedAttachments
        ? text
        : buildUserMessage(
            text,
            ids.map((assetId) => ({
              assetId,
              url: uri,
              name: `${assetId}.png`,
              mimeType: "image/png",
            })),
          ).text;
      model.replies = replies;
      model.calls = [];
      const events: StreamEvent[] = [];
      for await (const event of adaptDeepAgentStream({
        conversationId: sessionId,
        sessionId,
        runId: `run-${++runId}`,
        stream: agent.streamEvents(
          {
            messages: [new HumanMessage(enriched)],
          },
          {
            version: "v2",
            configurable: {
              ...base,
              user_attachment_map: attachments,
              ...(orderedAttachments
                ? { user_attachments: orderedAttachments }
                : {}),
            },
          },
        ),
      }))
        events.push(event);
      expect(events.find(({ type }) => type === "run.failed")).toBeUndefined();
      expect(events.at(-1)?.type).toBe("run.completed");
      return events;
    },
  };
}

it("replays four-reference revisions, first-call guards, explicit generated edits, and starting a fresh task", async () => {
  const f = await fixture();
  await f.turn(
    "保留手部暖光。模特不戴眼镜。合成这四张图。",
    [toolReply(generate("first", f.refs)), () => new AIMessage("初版已生成")],
    f.urls(),
  );
  const first = activeCreativeTask(await f.snapshots())?.revisions[0];
  expect(first).toMatchObject({
    rev: 1,
    parentRev: null,
    fullPrompt: prompt,
    status: "completed",
    aspectRatio: "4:3",
    aspectRatioSource: "harness_primary_ref_fallback",
  });
  const originalRefs = f.refs.map((id) => `asset:${id}`);
  expect(first?.inputImages).toEqual(originalRefs);
  if (!first?.outputImageRef) throw new Error("Missing generated reference");
  const editRef = first.outputImageRef;
  f.submit.mockClear();
  await f.turn(
    "请微调手部姿态",
    [
      toolReply(generate("wrong-reference", [editRef])),
      (messages) => {
        expect(f.submit).not.toHaveBeenCalled();
        expect(
          expectToolResult(
            messages,
            "guard_missing_original_refs",
          ).allOriginalRefs.map(
            ({ imageRef }: { imageRef: string }) => imageRef,
          ),
        ).toEqual(originalRefs);
        return toolReply(generate("correct-reference", originalRefs))(messages);
      },
    ],
    f.urls(),
  );
  expect(f.submit).toHaveBeenCalledTimes(1);
  const second = activeCreativeTask(await f.snapshots())?.revisions[1];
  expect(f.submit.mock.calls[0]?.[0].inputImages).toEqual(
    f.refs.map(() => f.uri),
  );
  expect(second).toMatchObject({
    rev: 2,
    parentRev: 1,
    mode: "original_refs_retry",
  });
  f.submit.mockClear();
  await f.turn("就在刚生成的这张图上修一个小点", [
    toolReply(
      generate("local-patch", [editRef], { prompt: "Retouch one small spot." }),
    ),
  ]);
  expect(f.submit).toHaveBeenCalledTimes(1);
  expect(activeCreativeTask(await f.snapshots())?.revisions[2]).toMatchObject({
    mode: "generated_edit",
  });
  f.submit.mockClear();
  await f.turn("调整角度", [
    toolReply(generate("missing-first", [])),
    (messages) => {
      expectToolResult(messages, "guard_missing_original_refs");
      expect(f.submit).not.toHaveBeenCalled();
      return toolReply(generate("missing-second", []))(messages);
    },
  ]);
  expect(f.submit).toHaveBeenCalledTimes(1);
  await f.turn(
    "新任务，参考这张新图做海报",
    [toolReply(generate("fresh", ["new-reference"]))],
    f.urls(["new-reference"]),
  );
  const ledger = await f.snapshots();
  expect(ledger.tasks).toHaveLength(2);
  expect(
    activeCreativeTask(ledger)?.originalRefs.map(({ imageRef }) => imageRef),
  ).toEqual(["asset:new-reference"]);
});

it("forks on style replacement, synchronizes explicit reference removal, and preserves style when refs are reattached", async () => {
  const f = await fixture();
  const [a, b, c, d] = f.refs.map((id) => `asset:${id}`);
  const [refA, refB, refC, refD] = f.refs;
  if (!a || !b || !c || !d || !refA || !refB || !refC || !refD)
    throw new Error("Missing fixture refs");
  await f.turn(
    "生成蓝调海报",
    [toolReply(generate("seed", [refA, refB]))],
    f.urls([refA, refB]),
  );
  const old = activeCreativeTask(await f.snapshots());
  if (!old) throw new Error("Missing initial task");
  const oldId = old.taskId;

  await f.turn(
    "生成类似这张图片风格试试",
    [
      (messages) => {
        const xml = requestText(messages);
        expect(xml).not.toContain("<baseline_full_prompt");
        expect(xml).toContain(`image_ref="${a}"`);
        return toolReply(
          generate("style-switch", [refA, refC], {
            prompt: "A new pop art portrait.",
          }),
        )(messages);
      },
    ],
    f.urls([refC]),
  );
  let ledger = await f.snapshots();
  expect(ledger.tasks).toHaveLength(2);
  expect(
    ledger.tasks
      .find(({ taskId }) => taskId === oldId)
      ?.originalRefs.map(({ imageRef }) => imageRef),
  ).toEqual([a, b]);
  expect(
    activeCreativeTask(ledger)?.originalRefs.map(({ imageRef }) => imageRef),
  ).toEqual([a, c]);

  await f.turn("去掉图 2，只用原稿", [
    toolReply(generate("remove-ref", [refA], { prompt })),
  ]);
  ledger = await f.snapshots();
  expect(ledger.tasks).toHaveLength(2);
  expect(
    activeCreativeTask(ledger)?.originalRefs.map(({ imageRef }) => imageRef),
  ).toEqual([a]);

  await f.turn(
    "保持刚才的波普风格，改成图2的正面角度",
    [
      (messages) => {
        const xml = requestText(messages);
        expect(xml).toContain("<baseline_full_prompt");
        expect(xml).toContain("沿用上一版风格");
        return toolReply(
          generate("keep-style", [refA, refD], {
            prompt: `${prompt} FRONT VIEW.`,
          }),
        )(messages);
      },
    ],
    f.urls([refD]),
  );
  const kept = activeCreativeTask(await f.snapshots());
  expect(kept?.taskId).toBe(ledger.activeTaskId);
  expect(kept?.originalRefs.map(({ imageRef }) => imageRef)).toEqual([a, d]);
});

it("keeps style while replacing reattached refs without drift or later missing-ref guards", async () => {
  const f = await fixture();
  const [a, c, d] = f.refs;
  if (!a || !c || !d) throw new Error("Missing fixture refs");
  await f.turn(
    "生成波普风格海报",
    [toolReply(generate("seed", [a, c]))],
    f.urls([a, c]),
  );
  const before = activeCreativeTask(await f.snapshots());
  if (!before) throw new Error("Missing initial task");
  await f.turn(
    "保持刚才的波普风格，改成图2的正面角度",
    [
      (messages) => {
        const xml = requestText(messages);
        expect(xml).toContain("<baseline_full_prompt");
        expect(xml).toContain("沿用上一版风格");
        return toolReply(
          generate("keep-style-replace", [a, d], {
            prompt: "A thoroughly rewritten monochrome composition.",
          }),
        )(messages);
      },
    ],
    f.urls([a, d]),
  );
  let task = activeCreativeTask(await f.snapshots());
  expect(task?.taskId).toBe(before.taskId);
  expect(task?.originalRefs.map(({ imageRef }) => imageRef)).toEqual([
    `asset:${a}`,
    `asset:${d}`,
  ]);
  expect(task?.revisions.at(-1)?.rev).toBe(2);
  await f.turn("微调正面角度", [
    toolReply(generate("keep-style-followup", [a, d])),
  ]);
  task = activeCreativeTask(await f.snapshots());
  expect(task?.originalRefs.map(({ imageRef }) => imageRef)).toEqual([
    `asset:${a}`,
    `asset:${d}`,
  ]);
});

it.each([
  "换成水彩画风",
  "改成水彩风格",
  "换成日漫风格",
  "切换为像素画风",
  "换个二次元画风",
  "做成水彩画风",
  "试试油画风格",
  "switch to watercolor style",
  "change to pop art style",
  "try anime style",
])("forks a fresh style direction for %s", async (text) => {
  const f = await fixture();
  const [a, b, c] = f.refs;
  if (!a || !b || !c) throw new Error("Missing fixture refs");
  await f.turn(
    "生成蓝调图",
    [toolReply(generate("seed-style", [a, b]))],
    f.urls([a, b]),
  );
  const old = activeCreativeTask(await f.snapshots());
  await f.turn(
    text,
    [
      (messages) => {
        expect(requestText(messages)).not.toContain("<baseline_full_prompt");
        return toolReply(
          generate("new-style", [a, c], { prompt: "A new watercolor style." }),
        )(messages);
      },
    ],
    f.urls([c]),
  );
  const ledger = await f.snapshots();
  expect(ledger.tasks).toHaveLength(2);
  expect(activeCreativeTask(ledger)?.taskId).not.toBe(old?.taskId);
});

it.each(["双手可以去掉", "去掉构图里的杂物", "去掉背景贴图"])(
  "does not mistake ordinary scene edits for reference removal: %s",
  async (text) => {
    const f = await fixture();
    const [a, b] = f.refs;
    if (!a || !b) throw new Error("Missing fixture refs");
    await f.turn(
      "建立任务",
      [toolReply(generate("seed-non-ref", [a, b]))],
      f.urls([a, b]),
    );
    await f.turn(text, [
      toolReply(generate("missing-non-ref", [a])),
      (messages) => {
        expectToolResult(messages, "guard_missing_original_refs");
        return new AIMessage("继续按原参考图修订。");
      },
    ]);
  },
);

it("forks R7 reattached bundles without the old visual baseline", async () => {
  const f = await fixture({ vision: true });
  const [a, c, d] = f.refs;
  if (!a || !c || !d) throw new Error("Missing fixture refs");
  await f.turn(
    "制作波普风格头像",
    [
      toolReply(
        generate("pop-seed", [a, c], {
          prompt: "Keep the pop art dots and saturated palette. A portrait.",
        }),
      ),
    ],
    f.urls([a, c]),
  );
  const old = activeCreativeTask(await f.snapshots());
  expect(old?.revisions[0]?.criticReport?.objectiveIssues).toEqual([
    "手部比例偏大",
  ]);
  await f.turn(
    "图1是我的设计的形象，帮我把任务改成图2的正面的角度，双手可以去掉",
    [
      (messages) => {
        const xml = requestText(messages);
        expect(xml).not.toContain("<baseline_full_prompt");
        expect(xml).not.toContain("<constraint ");
        expect(xml).not.toContain("<avoid_regressions>");
        return toolReply(
          generate("ink-direction", [a, d], {
            prompt: "Black and white ink line drawing, front view.",
          }),
        )(messages);
      },
    ],
    f.urls([a, d]),
  );
  const ledger = await f.snapshots();
  const next = activeCreativeTask(ledger);
  expect(ledger.tasks).toHaveLength(2);
  expect(next?.taskId).not.toBe(old?.taskId);
  expect(next?.originalRefs.map(({ imageRef }) => imageRef)).toEqual([
    `asset:${a}`,
    `asset:${d}`,
  ]);
  expect(next?.lockedConstraints.filter(({ active }) => active)).toEqual([]);
  expect(f.submit).toHaveBeenCalledTimes(2);
});

it("soft-blocks ambiguous partial refs once and synchronizes after confirmation", async () => {
  const f = await fixture();
  const [a, b, c] = f.refs;
  if (!a || !b || !c) throw new Error("Missing fixture refs");
  await f.turn(
    "生成海报",
    [toolReply(generate("s6-seed", [a, b, c]))],
    f.urls([a, b, c]),
  );
  const taskId = activeCreativeTask(await f.snapshots())?.taskId;
  await f.turn(
    "帮我重做一版",
    [
      toolReply(generate("s6-first", [a, c])),
      (messages) => {
        const result = expectToolResult(
          messages,
          "guard_missing_original_refs",
        );
        expect(result.summary).toContain(
          "do not stuff deprecated old reference images back",
        );
        return toolReply(generate("s6-confirmed", [a, c]))(messages);
      },
    ],
    f.urls([a, c]),
  );
  let task = activeCreativeTask(await f.snapshots());
  expect(task?.taskId).toBe(taskId);
  expect(task?.originalRefs.map(({ imageRef }) => imageRef)).toEqual([
    `asset:${a}`,
    `asset:${c}`,
  ]);
  await f.turn(
    "把背景稍微提亮一点",
    [toolReply(generate("s6-followup", [a, c]))],
    f.urls([a, c]),
  );
  task = activeCreativeTask(await f.snapshots());
  expect(task?.originalRefs.map(({ imageRef }) => imageRef)).toEqual([
    `asset:${a}`,
    `asset:${c}`,
  ]);
});

it.each(["双手可以去掉", "去掉构图里的杂物", "去掉背景贴图"])(
  "keeps the missing-ref guard for ordinary edit wording: %s",
  async (text) => {
    const f = await fixture();
    const [a, b] = f.refs;
    if (!a || !b) throw new Error("Missing fixture refs");
    await f.turn(
      "初始化",
      [toolReply(generate("s7-seed", [a, b]))],
      f.urls([a, b]),
    );
    await f.turn(text, [
      toolReply(generate("s7-missing", [a])),
      (messages) => {
        expectToolResult(messages, "guard_missing_original_refs");
        return new AIMessage("继续。");
      },
    ]);
    expect(f.submit).toHaveBeenCalledTimes(1);
  },
);

it("blocks a generated image mixed with a new style ref unless explicitly editing it", async () => {
  const f = await fixture();
  const [a, b, c] = f.refs;
  if (!a || !b || !c) throw new Error("Missing fixture refs");
  await f.turn(
    "生成原图",
    [toolReply(generate("gen-seed", [a, b]))],
    f.urls([a, b]),
  );
  const generated = activeCreativeTask(await f.snapshots())?.revisions[0]
    ?.outputImageRef;
  if (!generated) throw new Error("Missing generated ref");
  await f.turn(
    "生成类似这张图片风格试试",
    [
      toolReply(generate("gen-mixed", [generated, c])),
      (messages) => {
        expectToolResult(messages, "guard_missing_original_refs");
        return new AIMessage("按目标参考重新提交。");
      },
    ],
    f.urls([c]),
  );
  expect(f.submit).toHaveBeenCalledTimes(1);
});

it("does not flag dropped prompt-sourced qualifiers as locked constraint drift", async () => {
  const f = await fixture();
  const [a, b] = f.refs;
  if (!a || !b) throw new Error("Missing fixture refs");
  const baseline = `Keep the cobalt lighting. ${"Detailed portrait with natural proportions and visible texture. ".repeat(18)}`;
  await f.turn(
    "生成图",
    [toolReply(generate("prompt-lock-seed", [a, b], { prompt: baseline }))],
    f.urls([a, b]),
  );
  const task = activeCreativeTask(await f.snapshots());
  expect(
    task?.lockedConstraints.some(({ source }) => source === "prompt"),
  ).toBe(true);
  await f.turn(
    "微调背景",
    [
      toolReply(
        generate("prompt-lock-revision", [a, b], {
          prompt: `${"Detailed portrait with natural proportions and visible texture. ".repeat(18)} A slightly brighter background.`,
        }),
      ),
    ],
    f.urls([a, b]),
  );
  expect(f.submit).toHaveBeenCalledTimes(2);
});

it("aligns a replaced primary ref and preserves explicit ratio", async () => {
  const f = await fixture();
  const [a, b, c] = f.refs;
  if (!a || !b || !c) throw new Error("Missing fixture refs");
  await f.turn(
    "建立任务",
    [toolReply(generate("ratio-seed", [b, a]))],
    f.urls([b, a]),
  );
  await f.turn(
    "换成水彩风格并去掉图2",
    [toolReply(generate("ratio-replace", [a, c]))],
    f.urls([c]),
  );
  expect(f.submit.mock.calls.at(-1)?.[0].aspectRatio).toBe("4:3");
  await f.turn(
    "换个水彩风格",
    [toolReply(generate("ratio-explicit", [a, c], { aspectRatio: "1:1" }))],
    f.urls([a, c]),
  );
  expect(f.submit.mock.calls.at(-1)?.[0].aspectRatio).toBe("1:1");
});

it("preserves cached ref metadata and sends only active refs to the visual critic after R2", async () => {
  const f = await fixture({ vision: true });
  const [a, b, c] = f.refs;
  if (!a || !b || !c) throw new Error("Missing fixture refs");
  await f.turn(
    "生成蓝调构图",
    [toolReply(generate("r2-seed", [a, b]))],
    f.urls([a, b]),
  );
  const old = activeCreativeTask(await f.snapshots());
  expect(old?.originalRefs[0]).toMatchObject({
    name: `${a}.png`,
    width: 2400,
    height: 1792,
  });
  await f.turn(
    `生成类似这张图片风格试试\n<input_images><image asset_id="${c}"/></input_images>`,
    [
      toolReply(
        generate("r2-switch", [a, c], { prompt: "A vivid pop art portrait." }),
      ),
    ],
    { [c]: f.uri },
    [{ assetId: c, dataUri: f.uri }],
  );
  const next = activeCreativeTask(await f.snapshots());
  expect(next?.originalRefs[0]).toMatchObject({
    imageRef: `asset:${a}`,
    name: `${a}.png`,
    width: 2400,
    height: 1792,
  });
  const criticText =
    f.model.criticMessages
      .at(-1)
      ?.map(({ text }) => text)
      .join("\\n") ?? "";
  expect(criticText).toContain('"inspectedRefCount":2');
  expect(criticText).toContain('"totalRefCount":2');
  expect(next?.originalRefs.map(({ imageRef }) => imageRef)).toEqual([
    `asset:${a}`,
    `asset:${c}`,
  ]);
  expect(next?.originalRefs.map(({ imageRef }) => imageRef)).not.toContain(
    `asset:${b}`,
  );
});

it("records the first attachment in the supplied order as the primary reference", async () => {
  const f = await fixture();
  const ordered = [...f.refs].reverse();
  await f.turn(
    "合成这四张图",
    [toolReply(generate("ordered", ordered))],
    f.urls(ordered),
  );
  const originals = activeCreativeTask(await f.snapshots())?.originalRefs;
  expect(originals?.map(({ imageRef }) => imageRef)).toEqual(
    ordered.map((id) => `asset:${id}`),
  );
  expect(originals?.[0]).toMatchObject({ index: 1, role: "primary" });
});

it("uses the attachment array in the absence of XML, even with integer asset IDs", async () => {
  const f = await fixture({ vision: true });
  const ordered = ["10", "2"];
  const second = "data:image/png;base64,c2Vjb25k";
  await f.turn(
    "合成这两张图",
    [
      (messages) => {
        const visual = messages.find((message) =>
          message.text.includes("Attached image #1"),
        );
        expect(visual?.content).toEqual([
          {
            type: "text",
            text: expect.stringContaining("Attached image #1 (10)"),
          },
          { type: "image_url", image_url: { url: f.uri } },
          {
            type: "text",
            text: expect.stringContaining("Attached image #2 (2)"),
          },
          { type: "image_url", image_url: { url: second } },
        ]);
        return toolReply(generate("ordered-without-xml", ordered))(messages);
      },
    ],
    { "2": second, "10": f.uri },
    [
      { assetId: "10", dataUri: f.uri },
      { assetId: "2", dataUri: second },
    ],
  );
  const originals = activeCreativeTask(await f.snapshots())?.originalRefs;
  expect(originals?.map(({ imageRef }) => imageRef)).toEqual([
    "asset:10",
    "asset:2",
  ]);
  expect(originals?.[0]).toMatchObject({ index: 1, role: "primary" });
});

it.each(["新任务，画一只橘猫", "新任务，画一只橘猫，保留自然光"])(
  "starts a text-only task on the first call after a referenced task for %s",
  async (request) => {
    const f = await fixture();
    await f.turn(
      "合成这四张图",
      [toolReply(generate("first", f.refs))],
      f.urls(),
    );
    const previous = activeCreativeTask(await f.snapshots());
    expect(previous?.originalRefs).toHaveLength(4);
    f.submit.mockClear();

    await f.turn(request, [
      toolReply(generate("cat", [], { prompt: "A ginger cat." })),
      (messages) => {
        const result = messages.filter(ToolMessage.isInstance).at(-1);
        expect(result?.content).not.toContain("guard_missing_original_refs");
        expect(f.submit).toHaveBeenCalledTimes(1);
        return new AIMessage("橘猫已生成");
      },
    ]);

    const ledger = await f.snapshots();
    expect(ledger.tasks).toHaveLength(2);
    expect(ledger.tasks[0]).toEqual(previous);
    const task = activeCreativeTask(ledger);
    expect(task?.taskId).not.toBe(previous?.taskId);
    expect(task?.originalRefs).toEqual([]);
    expect(task?.revisions).toMatchObject([
      { rev: 1, parentRev: null, mode: "text_to_image", inputImages: [] },
    ]);
  },
);

it("clears an explicit tool choice when the pending guard removes the last tool", async () => {
  const createUserClient = () => {
    throw new Error("No database in the test");
  };
  const model = new ReplayModel(false);
  const harness = createImageHarness({
    createUserClient,
    imageVision: createImageVision({ createUserClient }),
    model,
    resolved: { route: "test:model", profile: {}, source: "unknown" },
  });
  const { beforeAgent, wrapToolCall, wrapModelCall } = harness.middleware;
  if (typeof beforeAgent !== "function" || !wrapToolCall || !wrapModelCall)
    throw new Error("Missing harness hooks");
  const runtime = { configurable: { thread_id: "pending-with-last-tool" } };
  const state = { messages: [new HumanMessage("生成一张海报")] };
  const generator = tool(() => "unused", {
    name: "generate_image",
    description: "Generator",
    schema: z.object({}),
  });
  try {
    await beforeAgent(state, runtime);
    await wrapToolCall(
      {
        state,
        runtime,
        tool: generator,
        toolCall: generate("pending-last-tool"),
      },
      () =>
        new ToolMessage({
          name: "generate_image",
          tool_call_id: "pending-last-tool",
          content: JSON.stringify({ jobPending: true, jobId: "pending-job" }),
        }),
    );
    await wrapModelCall(
      {
        state,
        runtime,
        model,
        messages: state.messages,
        tools: [generator],
        toolChoice: "required",
        systemPrompt: "",
        systemMessage: new SystemMessage(""),
      },
      (request) => {
        expect(request.tools).toEqual([]);
        expect(request).not.toHaveProperty("toolChoice");
        expect(requestText(request.messages)).toContain(
          "<pending_generation_guard>",
        );
        return new AIMessage("图片正在生成。");
      },
    );
  } finally {
    harness.dispose();
  }
});

it.each(["text", "canvas"] as const)(
  "starts an independent %s task after a reference-based task without resetting the old baseline",
  async (kind) => {
    const f = await fixture();
    await f.turn(
      "用这几张图片合成一张商业海报。",
      [toolReply(generate("poster", f.refs))],
      f.urls(),
    );
    const oldTask = activeCreativeTask(await f.snapshots());
    const refs = kind === "canvas" ? [await f.addCanvasReference()] : [];
    f.submit.mockClear();
    await f.turn(
      kind === "canvas"
        ? "用画布上的蓝色图片做一张头像。"
        : "画一只坐在窗边的橘猫。",
      [
        toolReply(
          generate("unrelated", refs, { prompt: "A cat by a window." }),
        ),
        (messages) => {
          const output = messages.filter(ToolMessage.isInstance).at(-1);
          expect(JSON.parse(String(output?.content))).toMatchObject({
            assetId: f.assetId,
          });
          return new AIMessage("完成。");
        },
      ],
    );
    expect(f.submit).toHaveBeenCalledTimes(1);
    const ledger = await f.snapshots();
    expect(ledger.tasks).toHaveLength(2);
    expect(
      ledger.tasks.find(({ taskId }) => taskId === oldTask?.taskId),
    ).toEqual(oldTask);
    expect(activeCreativeTask(ledger)?.revisions).toMatchObject([
      {
        rev: 1,
        parentRev: null,
        inputImages: refs,
        mode: kind === "canvas" ? "initial_from_refs" : "text_to_image",
      },
    ]);
  },
);

it.each([
  { label: "automatic", expected: "4:3" },
  { label: "manual auto", saved: "auto" as const, expected: "4:3" },
  {
    label: "saved GIF overridden with PNG",
    saved: "auto",
    format: "gif" as const,
    input: { outputFormat: "png" },
    expected: "4:3",
  },
  { label: "manual locked", saved: "16:9" as const, expected: "16:9" },
  { label: "explicit", input: { aspectRatio: "1:1" }, expected: "1:1" },
  { label: "GIF", input: { outputFormat: "gif" }, expected: undefined },
])(
  "aligns only eligible aspect ratios for $label",
  async ({ saved, format, input, expected }) => {
    const f = await fixture(
      saved
        ? {
            preference: {
              mode: "manual",
              models: ["test-image"],
              params: { aspectRatio: saved, outputFormat: format },
            },
          }
        : {},
    );
    const ref = f.refs.slice(0, 1);
    await f.turn(
      "生成一个产品图",
      [toolReply(generate("aspect", ref, input))],
      f.urls(ref),
    );
    expect(f.submit).toHaveBeenCalledTimes(1);
    expect(f.submit.mock.calls[0]?.[0].aspectRatio).toBe(expected);
    if (saved === "16:9" || input?.outputFormat === "gif") {
      const revision = activeCreativeTask(await f.snapshots())?.revisions[0];
      expect(revision?.aspectRatioSource).not.toBe(
        "harness_primary_ref_fallback",
      );
    }
  },
);

it("soft-blocks collapsed prompts and dropped locks once, then forwards the intentional revision", async () => {
  const f = await fixture();
  await f.turn(
    "保留手部暖光。模特不戴眼镜。",
    [toolReply(generate("seed", f.refs))],
    f.urls(),
  );
  f.submit.mockClear();
  const rewrite = "Switch to total darkness.";
  await f.turn(
    "微调角度",
    [
      toolReply(generate("drift-1", f.refs, { prompt: rewrite })),
      (messages) => {
        const result = expectToolResult(messages, "guard_prompt_drift_warning");
        expect(result).toMatchObject({
          baselineRev: 1,
          massiveRewrite: true,
          droppedConstraints: expect.arrayContaining([
            expect.objectContaining({ label: "保留手部暖光" }),
            expect.objectContaining({ label: "模特不戴眼镜" }),
          ]),
        });
        expect(f.submit).not.toHaveBeenCalled();
        return toolReply(generate("drift-2", f.refs, { prompt: rewrite }))(
          messages,
        );
      },
    ],
    f.urls(),
  );
  expect(f.submit).toHaveBeenCalledTimes(1);
});

it("streams pending status with old pixels and tools removed, then reconciles the completed job", async () => {
  const f = await fixture({ vision: true });
  f.submit.mockResolvedValueOnce({ jobId: "slow-job", pending: true });
  const ref = f.refs.slice(0, 1);
  const events = await f.turn(
    "基于附件生成海报",
    [
      toolReply({
        name: "view_images",
        id: "previous-preview",
        args: { imageRefs: [`asset:${ref[0]}`] },
      }),
      (messages) => {
        expect(hasPixels(messages)).toBe(true);
        expect(requestText(messages)).toContain(`Viewed image asset:${ref[0]}`);
        return toolReply(generate("pending", ref))(messages);
      },
      (messages) => {
        expect(hasPixels(messages)).toBe(false);
        expect(requestText(messages)).toContain("<pending_generation_guard>");
        expect(requestText(messages)).toContain("slow-job");
        const output = messages.filter(ToolMessage.isInstance).at(-1);
        expect(JSON.parse(String(output?.content))).toMatchObject({
          status: "pending",
          imageReady: false,
          ledgerRev: 1,
        });
        const serialized = output?.toJSON();
        expect(serialized).toMatchObject({
          kwargs: {
            content: output?.content,
            name: "generate_image",
            tool_call_id: "pending",
          },
        });
        expect(JSON.stringify(serialized)).not.toContain('"lc_kwargs"');
        expect(JSON.stringify(serialized)).not.toContain(
          "No new image is ready yet",
        );
        return toolReply(generate("forged-pending-retry", ref))(messages);
      },
      (messages) => {
        expectToolResult(messages, "guard_generation_pending");
        expect(hasPixels(messages)).toBe(false);
        return new AIMessage("图片仍在后台生成，完成后会自动出现在画布上。");
      },
    ],
    f.urls(ref),
  );
  for (const tool of ["generate_image", "list_images", "view_images", "task"])
    expect(f.model.calls.at(-1)?.tools).not.toContain(tool);
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: "message.delta",
        delta: expect.stringContaining("后台生成"),
      }),
    ]),
  );
  expect(f.model.criticCalls).toBe(0);
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: "tool.completed",
        toolName: "generate_image",
        output: expect.objectContaining({
          visualCheck: expect.objectContaining({
            status: "skipped",
            skipReason: "job_pending",
          }),
        }),
      }),
    ]),
  );
  expect(f.submit).toHaveBeenCalledTimes(1);
  const pending = activeCreativeTask(await f.snapshots());
  expect(pending?.activeBaselineRev).toBeNull();
  expect(pending?.revisions[0]).toMatchObject({
    status: "pending",
    fullPrompt: prompt,
    jobId: "slow-job",
    criticReport: { skipReason: "job_pending" },
  });
  await f.jobSucceeded("slow-job", f.assetId);
  await f.turn("刚才那版完成了吗？", [
    (messages) => {
      expect(requestText(messages)).toContain(`out=asset:${f.assetId}`);
      expect(requestText(messages)).toContain('active_baseline_rev="1"');
      expect(requestText(messages)).toContain(prompt);
      return new AIMessage("已经完成。");
    },
  ]);
  const complete = activeCreativeTask(await f.snapshots());
  expect(complete?.activeBaselineRev).toBe(1);
  expect(complete?.revisions[0]).toMatchObject({
    status: "completed",
    outputImageRef: `asset:${f.assetId}`,
    width: 1024,
    height: 768,
  });
});

it("streams completed images, isolates and meters the critic, and rejects model-generated retries", async () => {
  const f = await fixture({ vision: true });
  f.submit.mockResolvedValueOnce({
    jobId: "ready",
    assetId: f.assetId,
    imageUrl: "https://example.com/new.png",
  });
  const events = await f.turn("生成一张海报", [
    toolReply(generate("ready")),
    (messages) => {
      expect(requestText(messages)).toContain(
        '<latest_visual_critic rev="1" status="completed">',
      );
      expect(requestText(messages)).toContain("手部比例偏大");
      return toolReply(generate("unauthorized-retry"))(messages);
    },
    (messages) => {
      expectToolResult(messages, "guard_generation_finished");
      return new AIMessage("已生成，手部可以微调。");
    },
  ]);
  expect(f.model.criticCalls).toBe(1);
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: "tool.completed",
        toolName: "generate_image",
        output: expect.objectContaining({
          visualCheck: expect.objectContaining({
            status: "completed",
            verdict: "major_issues",
          }),
        }),
      }),
    ]),
  );
  expect(f.submit).toHaveBeenCalledTimes(1);
  expect(events.find(({ type }) => type === "run.completed")).toMatchObject({
    performance: {
      usageByKind: {
        critic: { inputTokens: 70, outputTokens: 10, totalTokens: 80 },
      },
    },
  });
  expect(
    JSON.stringify(
      events.filter(
        ({ type }) => type === "message.delta" || type === "thinking.delta",
      ),
    ),
  ).not.toContain("major_issues");
  expect(activeCreativeTask(await f.snapshots())?.revisions[0]).toMatchObject({
    criticReport: { status: "completed", ...criticAnswer },
  });
  await f.turn("先不生成", [
    (messages) => {
      expect(requestText(messages)).toContain(
        '<avoid source_rev="1">手部比例偏大</avoid>',
      );
      return new AIMessage("已记下手部比例问题。");
    },
  ]);
});

it("keeps same-batch completed results and pending jobs distinct", async () => {
  const f = await fixture({ vision: true });
  f.submit
    .mockResolvedValueOnce({ jobId: "parallel-pending", pending: true })
    .mockResolvedValueOnce({
      jobId: "parallel-complete",
      assetId: f.assetId,
      imageUrl: "https://example.com/new.png",
    });
  await f.turn("生成两个方案", [
    toolReply(generate("parallel-1"), generate("parallel-2")),
    (messages) => {
      const text = requestText(messages);
      expect(text).toContain("parallel-pending");
      expect(text).toContain(
        '<latest_visual_critic rev="2" status="completed">',
      );
      return new AIMessage("一张已完成，另一张仍在后台生成。");
    },
  ]);
  expect(f.submit).toHaveBeenCalledTimes(2);
  expect(f.model.criticCalls).toBe(1);
  expect(
    activeCreativeTask(await f.snapshots())?.revisions.map(
      ({ status }) => status,
    ),
  ).toEqual(["pending", "completed"]);
});

it("retains original refs and full rollback prompt through repeated compaction without checkpoint leakage", async () => {
  vi.stubEnv("LOOMIC_USER_CONTEXT_LIMIT", "32000");
  vi.stubEnv("LOOMIC_FALLBACK_BUFFER", "1000");
  vi.stubEnv("LOOMIC_RETAINED_MESSAGE_BUDGET", "900");
  const f = await fixture();
  const first = f.refs.map((ref) => `asset:${ref}`);
  await f.turn(
    "构图旧需求。".repeat(250),
    [toolReply(generate("first-compaction", f.refs))],
    f.urls(),
  );
  await f.turn(
    "调整细节。".repeat(250),
    [
      toolReply(
        generate("second-compaction", f.refs, {
          prompt: `${prompt} VERSION TWO.`,
        }),
      ),
    ],
    f.urls(),
  );
  let compacted = 0;
  for (const marker of [
    "补充需求。",
    "风格讨论。",
    "背景讨论。",
    "镜头讨论。",
    "主体讨论。",
    "光线讨论。",
  ])
    compacted += (await f.turn(marker.repeat(1750), [])).filter(
      ({ type }) => type === "context.compacted",
    ).length;
  const result = await f.turn(
    "回到第 1 版微调手部",
    [
      (messages) => {
        const state = requestText(messages);
        expect(state).toContain('<original_refs count="4">');
        for (const ref of first) expect(state).toContain(ref);
        expect(state).toContain(
          `<rollback_target_full_prompt rev="1">\n${prompt}`,
        );
        expect(state).toContain("VERSION TWO.");
        return toolReply(
          generate("rollback", f.refs, { prompt: `${prompt} ROLLBACK EDIT.` }),
        )(messages);
      },
    ],
    f.urls(),
  );
  compacted += result.filter(({ type }) => type === "context.compacted").length;
  expect(result).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: "tool.completed",
        toolName: "generate_image",
        output: expect.objectContaining({
          visualCheck: expect.objectContaining({
            status: "skipped",
            skipReason: "vision_unsupported_by_profile",
          }),
        }),
      }),
    ]),
  );
  expect(f.model.criticCalls).toBe(0);
  expect(compacted).toBeGreaterThanOrEqual(2);
  expect(f.model.summaryCalls).toBeGreaterThanOrEqual(2);
  const tuple = JSON.stringify(await f.checkpoint());
  expect(tuple).not.toContain("<active_creative_task");
  expect(tuple).not.toContain(";base64,");
  const last = activeCreativeTask(await f.snapshots())?.revisions.at(-1);
  expect(last).toMatchObject({ rev: 3, parentRev: 1 });
  expect(last?.criticReport).toMatchObject({
    status: "skipped",
    skipReason: "vision_unsupported_by_profile",
  });
});
