// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HomePrompt, type HomePromptHandle } from "@/components/home-prompt";
import { useImageModelPreference } from "@/hooks/use-image-model-preference";
import type { HomeExampleSelection } from "@/lib/home-example-seeds";

vi.mock("@/components/agent-model-selector", () => ({
  AgentModelSelector: () => <span data-testid="agent-selector" />,
}));
vi.mock("@/components/image-model-preference", () => ({
  ImageModelPreferencePopover: () => null,
}));
const catalogs = vi.hoisted(() => ({
  fetchModels: vi.fn(),
  fetchImageModels: vi.fn(),
}));
vi.mock("@/lib/server-api", () => catalogs);

const agentModel = "relay/conn-agent:gpt-6.1-sol";
const imageModel = "relay/conn-image:gpt-image-2.6-flare";
const agentKey = "zora:agent-model";
const imageKey = "zora:image-model-preference";

vi.mock("@/hooks/use-video-model-preference", () => ({
  useVideoModelPreference: () => ({
    preference: { mode: "manual", models: ["video-model"] },
    activeVideoGenerationPreference: {
      mode: "manual",
      models: ["video-model"],
    },
    catalogStatus: "ready",
    validatePreference: (value: unknown) => value,
  }),
}));

const seed: HomeExampleSelection = {
  categoryKey: "design",
  categoryLabel: "Design",
  title: "Poster",
  prompt: "Make a poster",
  previewImages: [],
  inputMentions: [
    {
      type: "image",
      name: "Product",
      imgSrc: "https://example.test/product.png",
    },
    { type: "tool", name: "Tool", imgSrc: "https://example.test/tool.svg" },
  ],
};

describe("HomePrompt", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(agentKey, agentModel);
    localStorage.setItem(
      imageKey,
      JSON.stringify({ mode: "manual", models: [imageModel] }),
    );
    catalogs.fetchModels.mockResolvedValue({ models: [{ id: agentModel }] });
    catalogs.fetchImageModels.mockResolvedValue({
      models: [{ id: imageModel }],
    });
  });
  afterEach(() => {
    cleanup();
  });

  it("fills through its handle and submits the selected model preferences", async () => {
    const onSubmit = vi.fn();
    const ref = { current: null } as React.RefObject<HomePromptHandle | null>;
    render(<HomePrompt ref={ref} onSubmit={onSubmit} />);

    act(() => ref.current?.fill("filled prompt"));
    const input = screen.getByPlaceholderText("让 Zora 帮你设计...");
    expect(input).toHaveValue("filled prompt");
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(onSubmit).toHaveBeenCalledWith(
      "filled prompt",
      undefined,
      { mode: "manual", models: [imageModel] },
      { mode: "manual", models: ["video-model"] },
      agentModel,
    );
    expect(input).toHaveValue("");
  });

  it("hands off Auto without sending its unavailable historical manual model or parameters", async () => {
    const saved = {
      mode: "auto",
      models: ["image-gone"],
      params: { resolution: "2k" },
    };
    localStorage.setItem(imageKey, JSON.stringify(saved));
    const onSubmit = vi.fn();
    render(<HomePrompt onSubmit={onSubmit} />);
    await userEvent.type(
      screen.getByPlaceholderText("让 Zora 帮你设计..."),
      "auto prompt{Enter}",
    );
    expect(onSubmit.mock.calls[0]?.slice(2, 4)).toEqual([
      { mode: "auto", models: [] },
      { mode: "manual", models: ["video-model"] },
    ]);
    expect(JSON.parse(localStorage.getItem(imageKey) ?? "null")).toEqual(saved);
  });

  it("sends safely before catalogs load and preserves unavailable stored models", async () => {
    type Catalog = { models: Array<{ id: string }> };
    let resolveAgent!: (value: Catalog) => void;
    let resolveImage!: (value: Catalog) => void;
    catalogs.fetchModels.mockReturnValueOnce(
      new Promise<Catalog>((resolve) => {
        resolveAgent = resolve;
      }),
    );
    catalogs.fetchImageModels.mockReturnValueOnce(
      new Promise<Catalog>((resolve) => {
        resolveImage = resolve;
      }),
    );
    localStorage.setItem(agentKey, "change2pro/responses:gpt-6.1-sol");
    localStorage.setItem(
      imageKey,
      JSON.stringify({
        mode: "manual",
        models: ["change2pro/image-openai:gpt-image-2.6-flare", imageModel],
      }),
    );
    const onSubmit = vi.fn();
    render(<HomePrompt onSubmit={onSubmit} />);
    const input = screen.getByPlaceholderText("让 Zora 帮你设计...");
    fireEvent.change(input, { target: { value: "immediate" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit.mock.calls[0]?.[2]).toEqual({
      mode: "manual",
      models: ["change2pro/image-openai:gpt-image-2.6-flare"],
    });
    expect(onSubmit.mock.calls[0]?.[4]).toBe(
      "change2pro/responses:gpt-6.1-sol",
    );
    expect(localStorage.getItem(agentKey)).toContain("change2pro/responses");

    await act(async () => {
      resolveAgent({ models: [{ id: agentModel }] });
      resolveImage({ models: [{ id: imageModel }] });
    });
    await waitFor(() =>
      expect(localStorage.getItem(agentKey)).toBe(
        "change2pro/responses:gpt-6.1-sol",
      ),
    );
    expect(JSON.parse(localStorage.getItem(imageKey) ?? "null")).toEqual({
      mode: "manual",
      models: ["change2pro/image-openai:gpt-image-2.6-flare", imageModel],
    });
    fireEvent.change(input, { target: { value: "catalog ready" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit.mock.calls[1]?.[2]).toEqual({
      mode: "manual",
      models: ["change2pro/image-openai:gpt-image-2.6-flare"],
    });
    expect(onSubmit.mock.calls[1]?.[4]).toBe(
      "change2pro/responses:gpt-6.1-sol",
    );
  });

  it("retains preferences when one catalog fails and the other is empty", async () => {
    catalogs.fetchModels
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"));
    catalogs.fetchImageModels.mockResolvedValueOnce({ models: [] });
    const onSubmit = vi.fn();
    render(<HomePrompt onSubmit={onSubmit} />);
    await act(async () => {});
    expect(localStorage.getItem(agentKey)).toBe(agentModel);
    expect(JSON.parse(localStorage.getItem(imageKey) ?? "null")).toEqual({
      mode: "manual",
      models: [imageModel],
    });
  });

  it("keeps a newer image choice when an older catalog arrives late", async () => {
    type Catalog = { models: Array<{ id: string }> };
    let resolveRequest!: (value: Catalog) => void;
    catalogs.fetchImageModels.mockReturnValueOnce(
      new Promise<Catalog>((resolve) => {
        resolveRequest = resolve;
      }),
    );
    const { result } = renderHook(() => useImageModelPreference());
    const selected = { mode: "manual" as const, models: ["relay/current:img"] };
    act(() => {
      localStorage.setItem(imageKey, JSON.stringify(selected));
      window.dispatchEvent(new StorageEvent("storage", { key: imageKey }));
    });
    await act(async () => resolveRequest({ models: [{ id: imageModel }] }));
    expect(result.current.preference).toEqual(selected);
    expect(JSON.parse(localStorage.getItem(imageKey) ?? "null")).toEqual(
      selected,
    );
  });

  it("merges seed image mentions with uploaded attachments and can clear the seed", async () => {
    const onSubmit = vi.fn();
    const onClear = vi.fn();
    const attachment = {
      assetId: "upload-1",
      url: "https://example.test/upload.png",
      mimeType: "image/png",
      source: "upload" as const,
      name: "upload.png",
    };
    render(
      <HomePrompt
        onSubmit={onSubmit}
        selectedSeed={seed}
        onClearSelectedSeed={onClear}
        readyAttachments={[attachment]}
        attachments={[]}
      />,
    );

    expect(screen.getByText("Poster")).toBeInTheDocument();
    expect(screen.getByAltText("Product")).toBeInTheDocument();
    await userEvent.type(
      screen.getByPlaceholderText("让 Zora 帮你设计..."),
      "seed prompt",
    );
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(onSubmit).toHaveBeenCalledWith(
      "seed prompt",
      [
        attachment,
        {
          assetId: "seed-design-0",
          url: "https://example.test/product.png",
          mimeType: "image/webp",
          source: "upload",
          name: "Product",
        },
      ],
      { mode: "manual", models: [imageModel] },
      { mode: "manual", models: ["video-model"] },
      agentModel,
    );
    await userEvent.click(screen.getByRole("button", { name: "清除" }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it("submits on Enter but ignores IME composition and handles pasted images", async () => {
    const onSubmit = vi.fn();
    const onAddFiles = vi.fn();
    render(<HomePrompt onSubmit={onSubmit} onAddFiles={onAddFiles} />);
    const input = screen.getByPlaceholderText("让 Zora 帮你设计...");
    await userEvent.type(input, "hello");
    fireEvent(
      input,
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        isComposing: true,
      }),
    );
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", shiftKey: false });
    expect(onSubmit).toHaveBeenCalledOnce();

    const file = new File(["image"], "pasted.png", { type: "image/png" });
    fireEvent.paste(input, {
      clipboardData: {
        items: [{ type: "image/png", getAsFile: () => file }],
      },
    });
    expect(onAddFiles).toHaveBeenCalledWith([file]);
  });
});
