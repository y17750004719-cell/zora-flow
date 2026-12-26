import { AgentSection } from "@/components/agent-section";
import {
  updateAgentRunnerConfig,
  updateAgentRunnerDefaults,
} from "@/lib/agent-runners-api";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ModelListResponse } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

const persisted = vi.hoisted(() => ({
  engine: "builtin",
  model: "",
  effort: "default",
}));

vi.mock("@/hooks/use-agent-runners", () => ({
  useAgentRunners: () => ({
    overview: {
      defaultEngine: persisted.engine,
      defaultReasoningEffort: "low",
    },
    hasEnabledExternalRunners: true,
    codex: {
      config: {
        defaultModel: persisted.model || undefined,
        defaultReasoningEffort: persisted.effort,
      },
      probe: {
        models: [
          {
            id: "cli",
            displayName: "CLI model",
            thinking: {
              supported: true,
              defaultEffort: "default",
              mode: "levels",
              efforts: ["high", "xhigh"],
            },
          },
        ],
      },
    },
  }),
}));

vi.mock("@/lib/agent-runners-api", () => ({
  updateAgentRunnerConfig: vi.fn(async () => ({})),
  updateAgentRunnerDefaults: vi.fn(async () => ({})),
}));

afterEach(cleanup);

it("saves each engine’s model and effort through its own settings", async () => {
  const onSave = vi.fn(async () => {});
  const fetchModels = async (): Promise<ModelListResponse> => ({
    models: [
      {
        id: "builtin",
        provider: "openai",
        name: "Builtin model",
        thinking: {
          supported: true,
          defaultEffort: "default",
          mode: "levels",
          efforts: ["low", "medium"],
        },
      },
    ],
    defaultModel: "builtin",
  });
  const view = (
    <AgentSection
      token="fixture"
      defaultModel="builtin"
      fetchModels={fetchModels}
      onSave={onSave}
    />
  );
  const { rerender } = render(view);
  await screen.findByText("Builtin model (openai)");
  fireEvent.change(screen.getByLabelText("默认推理强度"), {
    target: { value: "medium" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存更改" }));
  await waitFor(() =>
    expect(updateAgentRunnerDefaults).toHaveBeenCalledWith("fixture", {
      defaultEngine: "builtin",
      defaultReasoningEffort: "medium",
    }),
  );
  await screen.findByText("Agent 设置已更新。");
  fireEvent.change(screen.getByLabelText("默认智能体引擎"), {
    target: { value: "codex" },
  });
  expect(screen.queryByText("Builtin model (openai)")).toBeNull();
  fireEvent.change(screen.getByLabelText("默认模型"), {
    target: { value: "cli" },
  });
  fireEvent.change(screen.getByLabelText("默认推理强度"), {
    target: { value: "xhigh" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存更改" }));
  await waitFor(() =>
    expect(updateAgentRunnerDefaults).toHaveBeenCalledWith("fixture", {
      defaultEngine: "codex",
    }),
  );
  expect(updateAgentRunnerConfig).toHaveBeenCalledWith("fixture", {
    defaultModel: "cli",
    defaultReasoningEffort: "xhigh",
  });
  expect(onSave).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "保存更改" })).toHaveProperty(
      "disabled",
      true,
    ),
  );
  persisted.engine = "codex";
  persisted.model = "cli";
  persisted.effort = "high";
  rerender(
    <AgentSection
      token="fixture"
      defaultModel="builtin"
      fetchModels={fetchModels}
      onSave={onSave}
    />,
  );
  expect(screen.getByLabelText("默认推理强度")).toHaveProperty("value", "high");
});
