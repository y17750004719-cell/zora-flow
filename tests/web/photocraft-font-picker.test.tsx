import "@testing-library/jest-dom/vitest";
import { PhotoCraftFontPicker } from "@/components/editors/photocraft-font-picker";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { SystemFontFamily } from "@zora/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { local, editor, listLocalFonts, recentLocalFontIds } = vi.hoisted(
  () => ({
    local: {
      families: [] as SystemFontFamily[],
      recent: [] as string[],
      auto: false,
    },
    editor: {
      session: {
        seq: 1,
        ready: true,
        loadedFontIds: new Set<string>(),
        loadingFontIds: new Set<string>(),
      },
      injectLocalFont: vi.fn(),
    },
    listLocalFonts: vi.fn(),
    recentLocalFontIds: vi.fn(),
  }),
);
vi.mock("@/lib/auth-context", () => ({
  useAuth: () => ({ session: { access_token: "local" } }),
}));
vi.mock("@/lib/photocraft/photocraft-context", () => ({
  usePhotoCraft: () => editor,
}));
vi.mock("@/lib/photocraft/local-fonts", () => ({
  autoRestoreLocalFonts: () => local.auto,
  listLocalFonts,
  recentLocalFontIds,
  setAutoRestoreLocalFonts: vi.fn(),
}));

const family = (
  name: string,
  faces: SystemFontFamily["faces"],
): SystemFontFamily => ({
  family: name,
  localizedNames: [],
  styles: faces.map((face) => face.style),
  cjk: true,
  source: "local",
  faces,
});
const face = (
  id: string,
  format: "ttf" | "otf" | "ttc",
  style: string,
  size = 1024,
): SystemFontFamily["faces"][number] => ({
  id,
  family: "Songti SC",
  localizedNames: [],
  style,
  postscriptName: null,
  format,
  weight: 400,
  italic: false,
  size,
});

beforeEach(() => {
  local.families = [
    family("Songti SC", [
      face("00000000000000000001", "ttc", "Regular", 63_800_000),
      face("00000000000000000002", "ttc", "Bold", 63_800_000),
      face("00000000000000000003", "ttf", "Light"),
      face("00000000000000000004", "otf", "Semibold"),
    ]),
  ];
  local.recent = [];
  local.auto = false;
  editor.session = {
    seq: 1,
    ready: true,
    loadedFontIds: new Set(),
    loadingFontIds: new Set(),
  };
  editor.injectLocalFont.mockReset().mockImplementation(async (id: string) => {
    editor.session.loadedFontIds = new Set([
      ...editor.session.loadedFontIds,
      id,
    ]);
    local.recent = [id, ...local.recent.filter((item) => item !== id)];
    return true;
  });
  listLocalFonts.mockImplementation(async () => local.families);
  recentLocalFontIds.mockImplementation(() => local.recent);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function openPicker() {
  render(<PhotoCraftFontPicker />);
  fireEvent.click(screen.getByRole("button", { name: "本机字体" }));
}

describe("PhotoCraft local font picker", () => {
  it("merges TTC faces, shows styles for separate files, and uses neutral gray classes", async () => {
    const { container } = render(<PhotoCraftFontPicker />);
    fireEvent.click(screen.getByRole("button", { name: "本机字体" }));
    await screen.findByText(/多字重：Regular \/ Bold/);
    expect(screen.getAllByRole("button", { name: /Songti SC/ })).toHaveLength(
      3,
    );
    expect(screen.getByText(/TTF · Light/)).toBeInTheDocument();
    expect(screen.getByText(/OTF · Semibold/)).toBeInTheDocument();
    expect(screen.getByText(/大文件/)).toBeInTheDocument();
    const classes = [...container.querySelectorAll("*")]
      .map((node) => node.getAttribute("class") ?? "")
      .join(" ");
    expect(classes).not.toMatch(
      /(?:olive|lime|green|bg-accent|text-accent|bg-primary)/i,
    );
  });

  it("refreshes the loaded tab after immutable loaded font set replacement", async () => {
    openPicker();
    const row = await screen.findByRole("button", {
      name: /多字重：Regular \/ Bold/,
    });
    fireEvent.click(row);
    await waitFor(() => expect(row).toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "已加载" }));
    expect(
      screen.getByRole("button", { name: /多字重：Regular \/ Bold/ }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "常用" }));
    expect(
      screen.getByRole("button", { name: /多字重：Regular \/ Bold/ }),
    ).toBeDisabled();
  });

  it("stops picker keyboard events and closes on Escape or outside pointer", async () => {
    openPicker();
    const bubbling = vi.fn();
    document.addEventListener("keydown", bubbling);
    const input = screen.getByPlaceholderText("搜索中文或英文名");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(bubbling).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByText("多字重：Regular / Bold")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "本机字体" }));
    await screen.findByText(/多字重：Regular \/ Bold/);
    fireEvent.pointerDown(document.body);
    await waitFor(() =>
      expect(screen.queryByText(/多字重：Regular \/ Bold/)).toBeNull(),
    );
    document.removeEventListener("keydown", bubbling);
  });

  it("restores recent fonts one at a time and exposes load all recent", async () => {
    local.recent = ["00000000000000000003", "00000000000000000004"];
    openPicker();
    await screen.findByText(/多字重：Regular \/ Bold/);
    fireEvent.click(screen.getByRole("button", { name: "载入全部常用" }));
    await waitFor(() =>
      expect(editor.injectLocalFont).toHaveBeenCalledTimes(2),
    );
    expect(editor.injectLocalFont.mock.invocationCallOrder[0]).toBeLessThan(
      editor.injectLocalFont.mock.invocationCallOrder[1] ?? 0,
    );
    expect(editor.injectLocalFont).toHaveBeenNthCalledWith(
      1,
      "00000000000000000003",
      "Songti SC",
      ["00000000000000000003"],
    );
  });

  it("auto restores recent fonts serially and drops stale list responses", async () => {
    local.recent = ["00000000000000000003", "00000000000000000004"];
    let active = 0;
    let maximum = 0;
    editor.injectLocalFont.mockImplementation(async (id: string) => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 0));
      editor.session.loadedFontIds = new Set([
        ...editor.session.loadedFontIds,
        id,
      ]);
      active--;
      return true;
    });
    local.auto = true;
    render(<PhotoCraftFontPicker />);
    await waitFor(() =>
      expect(editor.injectLocalFont).toHaveBeenCalledTimes(2),
    );
    expect(maximum).toBe(1);

    cleanup();
    editor.injectLocalFont.mockReset();
    let finish: (families: SystemFontFamily[]) => void = () => {};
    listLocalFonts.mockReset().mockImplementationOnce(
      () =>
        new Promise<SystemFontFamily[]>((resolve) => {
          finish = resolve;
        }),
    );
    editor.session.seq = 10;
    render(<PhotoCraftFontPicker />);
    await waitFor(() => expect(listLocalFonts).toHaveBeenCalledOnce());
    editor.session.seq = 11;
    await act(async () => finish(local.families));
    expect(editor.injectLocalFont).not.toHaveBeenCalled();
  });

  it("offers a refresh action and reloads the list", async () => {
    openPicker();
    await screen.findByText(/多字重：Regular \/ Bold/);
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(listLocalFonts).toHaveBeenCalledTimes(2));
  });
});
