import "@testing-library/jest-dom/vitest";
import { PhotoCraftFillBar } from "@/components/editors/photocraft-fill-bar";
import { fillBarPosition } from "@/lib/photocraft/fill-geometry";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ImageModelInfo, PhotoCraftSelection } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

const { fetchModels } = vi.hoisted(() => ({ fetchModels: vi.fn() }));
vi.mock("@/lib/server-api/workspace", () => ({
  fetchImageModels: fetchModels,
}));
const selection: PhotoCraftSelection = {
  bounds: [0, 0, 20, 40],
  screen: { x: 100, y: 170, width: 20, height: 40 },
  viewport: { x: 45, y: 30, width: 145, height: 210 },
  editing: false,
};
const model: ImageModelInfo = {
  id: "fixture/main:editable",
  provider: "fixture/main",
  providerId: "fixture",
  connectionId: "main",
  model: "editable",
  displayName: "Synthetic fill",
  description: "",
  imageCapabilities: {
    supportsEditMask: true,
    inputModes: ["image-to-image"],
    maxInputImages: 2,
    maxOutputs: 1,
    resolutions: [],
    qualities: [],
    outputFormats: ["png"],
  },
};
const props = () => ({
  selection,
  hidden: false,
  onCommand: vi.fn(),
  onSettings: vi.fn(),
  onSubmit: vi.fn(async () => false),
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("anchors above the selection when space below is insufficient", () => {
  expect(fillBarPosition(selection, 100, 40)).toEqual({ left: 60, top: 122 });
});

it("anchors the expanded width immediately in a narrow viewport", async () => {
  fetchModels.mockResolvedValue({ models: [] });
  const { container } = render(<PhotoCraftFillBar {...props()} />);
  fireEvent.click(screen.getByRole("button", { name: "生成式填充" }));
  expect(container.querySelector("[data-photocraft-fill-bar]")).toHaveStyle({
    left: "53px",
    width: "129px",
  });
  await screen.findByText("未配置支持选区编辑的生图模型。");
});

it("isolates composition and sends one empty-prompt request when clicked twice", async () => {
  fetchModels.mockResolvedValue({ models: [model] });
  const options = props();
  render(<PhotoCraftFillBar {...options} />);
  fireEvent.click(screen.getByRole("button", { name: "生成式填充" }));
  const prompt = screen.getByRole("textbox", { name: "填充提示词" });
  const generate = screen.getByRole("button", { name: /^生成$/ });
  await waitFor(() => expect(generate).toBeEnabled());
  fireEvent.compositionStart(prompt);
  fireEvent.keyDown(prompt, { key: "Enter", isComposing: true });
  fireEvent.keyDown(prompt, { key: "b" });
  expect(options.onSubmit).not.toHaveBeenCalled();
  expect(options.onCommand).not.toHaveBeenCalled();
  fireEvent.compositionEnd(prompt);
  fireEvent.click(generate);
  fireEvent.click(generate);
  expect(options.onSubmit).toHaveBeenCalledExactlyOnceWith(
    {
      binding: { connectionId: "fixture/main", modelId: "editable" },
      prompt: "",
    },
    [],
  );
});

it("preserves the prompt during a drag and exposes the model settings action", async () => {
  fetchModels.mockResolvedValue({ models: [] });
  const options = props();
  const { rerender } = render(<PhotoCraftFillBar {...options} />);
  fireEvent.click(screen.getByRole("button", { name: "生成式填充" }));
  const prompt = screen.getByRole("textbox", { name: "填充提示词" });
  fireEvent.change(prompt, { target: { value: "保留原提示词" } });
  rerender(<PhotoCraftFillBar {...options} hidden />);
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  rerender(<PhotoCraftFillBar {...options} />);
  expect(screen.getByRole("textbox")).toHaveValue("保留原提示词");
  expect(
    await screen.findByText("未配置支持选区编辑的生图模型。"),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^生成$/ })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "打开模型设置" }));
  expect(options.onSettings).toHaveBeenCalledOnce();
});

it("groups same-name models by supplier and submits the selected connection", async () => {
  fetchModels.mockResolvedValue({
    models: [
      model,
      {
        ...model,
        id: "second/edit:editable",
        provider: "second/edit",
        providerId: "second",
        connectionId: "edit",
      },
    ],
  });
  const options = props();
  render(<PhotoCraftFillBar {...options} />);
  fireEvent.click(screen.getByRole("button", { name: "生成式填充" }));
  const trigger = screen.getByRole("button", { name: "生图模型" });
  await waitFor(() =>
    expect(trigger).toHaveTextContent("Synthetic fill · fixture"),
  );
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const item = await screen.findByRole("group", { name: "second" });
  const choice = item.querySelector("[role=menuitemradio]");
  if (!choice) throw new Error("Second supplier option missing");
  expect(choice).toHaveTextContent("Synthetic fill");
  fireEvent.click(choice);
  expect(trigger).toHaveTextContent("Synthetic fill · second");
  fireEvent.click(screen.getByRole("button", { name: /^生成$/ }));
  expect(options.onSubmit).toHaveBeenCalledWith(
    {
      binding: { connectionId: "second/edit", modelId: "editable" },
      prompt: "",
    },
    [],
  );
});

it("keeps the trigger label concise for a unique model name", async () => {
  fetchModels.mockResolvedValue({ models: [model] });
  render(<PhotoCraftFillBar {...props()} />);
  fireEvent.click(screen.getByRole("button", { name: "生成式填充" }));
  const trigger = screen.getByRole("button", { name: "生图模型" });
  await waitFor(() => expect(trigger).toHaveTextContent(/^Synthetic fill$/));
});
