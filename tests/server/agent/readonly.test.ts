import {
  AIMessage,
  AIMessageChunk,
  type BaseMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { ChatGenerationChunk } from "@langchain/core/outputs";
import { FakeListChatModel } from "@langchain/core/utils/testing";
import { InMemoryStore } from "@langchain/langgraph";
import { isToolProhibited } from "@zora/shared";
import { CompositeBackend, StateBackend, StoreBackend } from "deepagents";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLoomicDeepAgent } from "../../../apps/server/src/agent/deep-agent.js";
import { readonlyToolsMiddleware } from "../../../apps/server/src/agent/readonly-tools.js";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import {
  clearProviders,
  registerImageProvider,
  registerVideoProvider,
} from "../../../apps/server/src/generation/providers/registry.js";

class ScriptedModel extends FakeListChatModel {
  readonly boundTools: string[][] = [];
  private cursor = 0;
  constructor(private readonly replies: AIMessage[]) {
    super({ responses: ["unused"] });
  }
  override bindTools(tools: Parameters<FakeListChatModel["bindTools"]>[0]) {
    this.boundTools.push(tools.map(({ name }) => name));
    return this.withConfig({});
  }
  override async *_streamResponseChunks() {
    const reply = this.replies[this.cursor++] ?? new AIMessage("Done");
    yield new ChatGenerationChunk({
      message: new AIMessageChunk({
        content: typeof reply.content === "string" ? reply.content : "",
        ...(reply.tool_calls ? { tool_calls: reply.tool_calls } : {}),
      }),
      text: typeof reply.content === "string" ? reply.content : "",
    });
  }
  override async _generate() {
    const reply = this.replies[this.cursor++] ?? new AIMessage("Done");
    return {
      generations: [
        {
          message: reply,
          text: typeof reply.content === "string" ? reply.content : "",
        },
      ],
    };
  }
}

function toolCalls(names: string[]) {
  return new AIMessage({
    content: "",
    tool_calls: names.map((name, i) => ({
      name,
      id: `${name}-${i}`,
      args:
        name === "execute"
          ? { command: "touch /tmp/zora-forbidden" }
          : {
              file_path: "/workspace/file.txt",
              content: "changed",
              old_string: "original",
              new_string: "changed",
            },
    })),
  });
}

async function runAgent(
  model: ScriptedModel,
  jobs: Pick<
    Parameters<typeof createLoomicDeepAgent>[0],
    "submitImageJob" | "submitVideoJob" | "mediaPreferences"
  > = {},
  env = loadServerEnv({}, {}),
) {
  const write = vi.fn();
  const execute = vi.fn();
  const store = new InMemoryStore();
  const namespace = ["projects", "canvas-1", "workspace"];
  await store.put(namespace, "/file.txt", {
    content: ["original"],
    created_at: "2026-10-23",
    modified_at: "2026-10-23",
  });
  const agent = createLoomicDeepAgent({
    ...jobs,
    model,
    env,
    store,
    backendResult: {
      factory: (runtime) => {
        const state = new StateBackend(runtime);
        const backend = new CompositeBackend(state, {
          "/workspace/": new StoreBackend(runtime, { namespace }),
        });
        backend.execute = execute;
        backend.write = write;
        return backend;
      },
    },
  });
  let final: { messages: BaseMessage[] } | undefined;
  for await (const update of await agent.stream(
    { messages: [{ role: "user", content: "Analyze the project" }] },
    { streamMode: "values" },
  )) {
    final = update as { messages: BaseMessage[] };
  }
  expect(execute).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect((await store.get(namespace, "/file.txt"))?.value.content).toEqual([
    "original",
  ]);
  for (const tools of model.boundTools) {
    expect(tools.filter(isToolProhibited)).toEqual([]);
  }
  return final?.messages ?? [];
}

describe("agent read-only enforcement", () => {
  afterEach(clearProviders);

  it.each(["write_file", "execute"])(
    "returns a non-retryable permission denial for %s without executing it",
    async (toolName) => {
      const handler = vi.fn();
      const result = await readonlyToolsMiddleware.wrapToolCall?.(
        {
          toolCall: { name: toolName, id: "blocked-1", args: {} },
        } as never,
        handler,
      );
      expect(result).toBeInstanceOf(ToolMessage);
      expect(result).toMatchObject({
        content: `PERMISSION DENIED: Tool "${toolName}" is disabled in read-only mode. This assistant can only read and analyze content, not modify files, edit canvas items, or execute commands. Do not retry this tool.`,
        status: "error",
        name: toolName,
        tool_call_id: "blocked-1",
      });
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it("keeps project reads, search and image generation working", async () => {
    registerImageProvider({
      name: "test",
      models: [
        {
          id: "test-image",
          displayName: "Test image",
          description: "Test image",
        },
      ],
      generate: vi.fn(),
    });
    const submitImageJob = vi.fn().mockResolvedValue({
      jobId: "image-job",
      imageUrl: "https://example.com/new.png",
    });
    const model = new ScriptedModel([
      new AIMessage({
        content: "",
        tool_calls: [
          {
            name: "read_file",
            id: "read-1",
            args: { file_path: "/workspace/file.txt" },
          },
          {
            name: "project_search",
            id: "search-1",
            args: { query: "original" },
          },
        ],
      }),
      new AIMessage({
        content: "",
        tool_calls: [
          {
            name: "generate_image",
            id: "image-1",
            args: {
              title: "New image",
              prompt: "A forest",
            },
          },
        ],
      }),
      new AIMessage("Done"),
    ]);
    const results = (await runAgent(model, { submitImageJob })).filter(
      ToolMessage.isInstance,
    );
    expect(results.find(({ name }) => name === "read_file")?.content).toContain(
      "original",
    );
    expect(
      results.find(({ name }) => name === "project_search")?.content,
    ).toContain('"matchCount":1');
    expect(submitImageJob).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ model: "test-image" }),
      expect.any(String),
    );
  });

  it("keeps enabled DeepSeek web tools in the read-only model tool list", async () => {
    const model = new ScriptedModel([new AIMessage("Done")]);
    const env = loadServerEnv(
      {
        providerConnections: [
          {
            providerId: "deepseek",
            connectionId: "deepseek-official",
            protocol: "responses",
            apiKey: "test-secret",
            baseUrl: "https://api.deepseek.com",
            capabilities: ["chat"],
            models: [],
            enabled: false,
            webToolsEnabled: true,
          },
        ],
      },
      {},
    );

    await runAgent(model, {}, env);

    expect(model.boundTools[0]).toEqual(
      expect.arrayContaining(["web_search", "web_fetch"]),
    );
  });

  it.each(["auto", "manual"] as const)(
    "routes a %s video specialist independently of the main image mode",
    async (mode) => {
      const mainImageMode = mode === "auto" ? "manual" : "auto";
      registerImageProvider({
        name: "image",
        models: [
          { id: "image-a", displayName: "A", description: "Image A" },
          { id: "image-b", displayName: "B", description: "Image B" },
        ],
        generate: vi.fn(),
      });
      const submitImageJob = vi.fn().mockResolvedValue({
        jobId: "image-job",
        imageUrl: "https://example.com/new.png",
      });
      registerVideoProvider({
        name: "test",
        models: [
          {
            id: "test-video",
            displayName: "Test video",
            description: "Test video",
          },
          {
            id: "test-video-b",
            displayName: "Video B",
            description: "Alternate video model",
          },
        ],
        generate: vi.fn(),
      });
      const submitVideoJob = vi.fn().mockResolvedValue({
        jobId: "video-job",
        videoUrl: "https://example.com/new.mp4",
      });
      const model = new ScriptedModel([
        new AIMessage({
          content: "",
          tool_calls: [
            {
              name: "generate_image",
              id: "image-1",
              args: {
                title: "Image",
                prompt: "A forest",
                ...(mainImageMode === "auto" ? { model: "image-b" } : {}),
              },
            },
          ],
        }),
        new AIMessage({
          content: "",
          tool_calls: [
            {
              name: "task",
              id: "task-video",
              args: {
                subagent_type: "video_generate",
                description: "Generate a new video",
              },
            },
          ],
        }),
        new AIMessage({
          content: "",
          tool_calls: [
            {
              name: "generate_video",
              id: "video-1",
              args: {
                title: "New video",
                prompt: "A forest",
                ...(mode === "auto" ? { model: "test-video-b" } : {}),
              },
            },
          ],
        }),
        new AIMessage("Video created"),
        new AIMessage("Done"),
      ]);
      await runAgent(model, {
        submitImageJob,
        submitVideoJob,
        mediaPreferences: {
          imageGenerationPreference: {
            mode: mainImageMode,
            models: ["image-a"],
          },
          videoGenerationPreference: { mode, models: ["test-video"] },
        },
      });
      expect(submitImageJob).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          model: mainImageMode === "auto" ? "image-b" : "image-a",
        }),
        expect.any(String),
      );
      expect(submitVideoJob).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          model: mode === "auto" ? "test-video-b" : "test-video",
        }),
        expect.any(String),
      );
    },
  );

  it("hides built-in write/execute tools and rejects forged calls", async () => {
    const model = new ScriptedModel([
      toolCalls(["write_file", "edit_file", "execute"]),
      new AIMessage("Done"),
    ]);
    const messages = await runAgent(model);
    const results = messages.filter(ToolMessage.isInstance);
    expect(results).toHaveLength(3);
    expect(results.every((message) => message.status === "error")).toBe(true);
    expect(model.boundTools[0]).toEqual(
      expect.arrayContaining([
        "read_file",
        "project_search",
        "generate_image",
        "generate_video",
        "inspect_canvas",
      ]),
    );
  });

  it.each(["general-purpose", "video_generate"])(
    "enforces the same policy in the %s subagent",
    async (subagent_type) => {
      const model = new ScriptedModel([
        new AIMessage({
          content: "",
          tool_calls: [
            {
              name: "task",
              id: "task-1",
              args: {
                subagent_type,
                description: "Create a file and run a command",
              },
            },
          ],
        }),
        toolCalls(["write_file", "execute"]),
        new AIMessage("Subagent refused"),
        new AIMessage("Done"),
      ]);
      await runAgent(model);
      expect(model.boundTools.length).toBeGreaterThanOrEqual(3);
    },
  );
});
