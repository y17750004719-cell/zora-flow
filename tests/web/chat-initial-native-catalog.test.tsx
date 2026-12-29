import { useChatSidebarInitialPrompt } from "@/hooks/use-chat-sidebar-initial-prompt";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

it.each([true, false])(
  "waits for the image catalog before resolving native fallback (model: %s)",
  async (hasModel) => {
    sessionStorage.clear();
    const sent = vi.fn();
    const initialPromptSent = { current: false };
    const validatePreferenceRef = {
      current: () =>
        hasModel
          ? { mode: "manual" as const, models: ["project-model"] }
          : undefined,
    };
    const common = {
      initialPrompt: "test",
      initialPromptSent,
      sessionsLoading: false,
      connected: true,
      agentModelRef: { current: null },
      validateModelRef: { current: () => null },
      validatePreferenceRef,
      validateVideoPreferenceRef: { current: () => undefined },
      handleSend: sent,
      activeSessionIdRef: { current: "session" },
      agentCatalogStatus: "ready",
      videoCatalogStatus: "ready",
      initialCatalogTimeoutMs: 5000,
      selectedAgentModel: null,
      imagePreference: { mode: "agent-native", models: [] },
      videoPreference: { mode: "auto", models: [] },
      thinkingEffort: "default",
      streaming: false,
      retryAgentCatalog: vi.fn(),
      retryImageCatalog: vi.fn(),
      retryVideoCatalog: vi.fn(),
    };
    const hook = renderHook(
      ({ status }) =>
        useChatSidebarInitialPrompt({
          ...common,
          imageCatalogStatus: status,
        } as never),
      { initialProps: { status: "loading" } },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(sent).not.toHaveBeenCalled();
    hook.rerender({ status: "ready" });
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(sent.mock.calls[0]?.[2].image).toEqual(
      hasModel ? { mode: "manual", models: ["project-model"] } : undefined,
    );
  },
);
