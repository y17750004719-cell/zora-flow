import { AgentAvatarSettingsSection } from "@/components/settings/agent-avatar-settings-section";
import {
  broadcastAgentBotPositionReset,
  saveGlobalAgentAvatar,
} from "@/lib/agent-avatar-sync";
import { ApiApplicationError } from "@/lib/server-api";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

vi.mock("@/components/agent-bot-avatar", () => ({
  AgentBotAvatar: ({
    config,
    size,
    state,
    surfaceTheme,
    previewClickTarget,
  }: {
    config: { type: string };
    size: number;
    state: "default" | "working";
    surfaceTheme: "light" | "dark";
    previewClickTarget?: boolean;
  }) => (
    <span
      data-testid="avatar-preview"
      data-size={size}
      data-state={state}
      data-surface={surfaceTheme}
    >
      {config.type}
      {previewClickTarget && (
        <button
          type="button"
          aria-label="播放 Agent 助手点击动效"
          onClick={(event) => {
            event.currentTarget.dataset.clicked = "true";
          }}
        />
      )}
    </span>
  ),
  AgentAvatarShapeGlyph: () => <span aria-hidden="true" />,
}));
vi.mock("react-colorful", () => ({
  HexColorPicker: ({
    color,
    onChange,
  }: {
    color: string;
    onChange: (value: string) => void;
  }) => (
    <button
      type="button"
      data-color={color}
      onClick={() => onChange("#112233")}
    >
      test picker drag
    </button>
  ),
}));
vi.mock("@/lib/agent-avatar-sync", () => ({
  saveGlobalAgentAvatar: vi.fn(
    async (_token: string, config: unknown) => config,
  ),
  broadcastAgentBotPositionReset: vi.fn(),
  subscribeAgentAvatarChanges: () => () => {},
}));
vi.mock("@/components/canvas/agent-bot-position", () => ({
  clearStoredBotPosition: () =>
    localStorage.removeItem("zora:agent-bot-position:v1"),
}));

describe("AgentAvatarSettingsSection", () => {
  it("toggles and highlights every preview and appearance choice", async () => {
    render(
      <AgentAvatarSettingsSection
        initialConfig={DEFAULT_AGENT_AVATAR_CONFIG}
        accessToken="token"
      />,
    );
    const preview = screen.getByTestId("avatar-preview");
    expect(preview.getAttribute("data-state")).toBe("default");
    expect(preview.getAttribute("data-surface")).toBe("light");
    const previewClick = screen.getByRole("button", {
      name: "播放 Agent 助手点击动效",
    });
    fireEvent.click(previewClick);
    expect(previewClick.getAttribute("data-clicked")).toBe("true");

    const pressed = (button: HTMLElement) => {
      expect(button.getAttribute("aria-pressed")).toBe("true");
      if (
        !button.className.includes("size-[22px]") &&
        !button.className.includes("rounded-full")
      ) {
        expect(button.className).toMatch(/font-semibold/);
      }
    };
    const working = screen.getByRole("button", { name: "工作中" });
    const idle = screen.getByRole("button", { name: "空闲" });
    fireEvent.click(working);
    expect(working.getAttribute("aria-pressed")).toBe("true");
    expect(preview.getAttribute("data-state")).toBe("working");
    expect(working.className).toMatch(/font-semibold/);
    fireEvent.click(idle);
    expect(idle.getAttribute("aria-pressed")).toBe("true");
    expect(preview.getAttribute("data-state")).toBe("default");
    expect(idle.className).toMatch(/font-semibold/);

    const dark = screen.getByRole("button", { name: "深色画布" });
    const light = screen.getByRole("button", { name: "浅色画布" });
    fireEvent.click(dark);
    expect(dark.getAttribute("aria-pressed")).toBe("true");
    expect(preview.getAttribute("data-surface")).toBe("dark");
    expect(dark.className).toMatch(/font-semibold/);
    fireEvent.click(light);
    expect(light.getAttribute("aria-pressed")).toBe("true");
    expect(preview.getAttribute("data-surface")).toBe("light");
    expect(light.className).toMatch(/font-semibold/);
    expect(saveGlobalAgentAvatar).not.toHaveBeenCalled();

    for (const title of ["造型", "材质", "表情", "帽子", "眼镜"]) {
      const group = screen
        .getAllByRole("group", { name: title })
        .find((element) => element.querySelectorAll("button").length > 1);
      expect(group).toBeTruthy();
      for (const button of group?.querySelectorAll("button") ?? []) {
        await act(async () => fireEvent.click(button));
        expect(button.getAttribute("aria-pressed")).toBe("true");
        pressed(button);
      }
    }

    const defaultColor = screen.getByRole("button", { name: "造型默认色" });
    for (const button of screen
      .getByRole("group", { name: "颜色" })
      .querySelectorAll<HTMLButtonElement>('button[aria-label^="选择颜色"]')) {
      await act(async () => fireEvent.click(button));
      expect(button.getAttribute("aria-pressed")).toBe("true");
      pressed(button);
    }
    await act(async () => fireEvent.click(defaultColor));
    expect(defaultColor.getAttribute("aria-pressed")).toBe("true");
    pressed(defaultColor);
    expect(vi.mocked(saveGlobalAgentAvatar)).toHaveBeenCalled();
  });

  it("previews selections immediately, saves discrete choices, and resets position", async () => {
    render(
      <AgentAvatarSettingsSection
        initialConfig={DEFAULT_AGENT_AVATAR_CONFIG}
        accessToken="token"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "猫咪" }));
    expect(screen.getByTestId("avatar-preview").textContent).toBe("cat");
    await waitFor(() =>
      expect(saveGlobalAgentAvatar).toHaveBeenCalledWith(
        "token",
        expect.objectContaining({ type: "cat" }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "恢复默认位置" }));
    expect(broadcastAgentBotPositionReset).toHaveBeenCalledOnce();
  });

  it("renders each appearance choice and validates, saves and clears hex colors", async () => {
    render(
      <AgentAvatarSettingsSection
        initialConfig={DEFAULT_AGENT_AVATAR_CONFIG}
        accessToken="token"
      />,
    );
    for (const [label, count] of [
      ["造型", 18],
      ["材质", 5],
      ["表情", 2],
      ["帽子", 5],
      ["眼镜", 4],
    ] as const) {
      expect(
        screen
          .getAllByRole("group", { name: label })
          .find((element) => element.querySelectorAll("button").length > 1)
          ?.querySelectorAll("button"),
      ).toHaveLength(count);
    }
    const save = vi.mocked(saveGlobalAgentAvatar);
    const custom = screen.getByRole("button", { name: "自定义颜色" });
    expect(custom.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(custom);
    expect(custom.getAttribute("aria-expanded")).toBe("true");
    const hex = screen.getByRole("textbox", { name: "Hex 颜色" });
    fireEvent.change(hex, { target: { value: "#12" } });
    fireEvent.blur(hex);
    expect(screen.getByRole("alert").textContent).toBe(
      "请输入 #RRGGBB 格式颜色",
    );
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(hex, { target: { value: "#abcdef" } });
    await act(async () => fireEvent.blur(hex));
    expect(save).toHaveBeenLastCalledWith("token", {
      ...DEFAULT_AGENT_AVATAR_CONFIG,
      color: "#ABCDEF",
    });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "选择颜色 #7C3AED" })),
    );
    expect(save).toHaveBeenLastCalledWith("token", {
      ...DEFAULT_AGENT_AVATAR_CONFIG,
      color: "#7C3AED",
    });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "造型默认色" })),
    );
    expect(save).toHaveBeenLastCalledWith("token", DEFAULT_AGENT_AVATAR_CONFIG);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "猫咪" })),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "恢复默认外观" })),
    );
    expect(screen.getByTestId("avatar-preview").textContent).toBe("ghost");
  });

  it("updates a translation-protected size readout and preview before saving", async () => {
    vi.useFakeTimers();
    const save = vi.mocked(saveGlobalAgentAvatar);
    render(
      <AgentAvatarSettingsSection
        initialConfig={DEFAULT_AGENT_AVATAR_CONFIG}
        accessToken="token"
      />,
    );
    const slider = screen.getByRole("slider", { name: "画布头像大小" });
    const readout = screen.getByText("56px");
    const preview = screen.getByTestId("avatar-preview");
    expect(readout.getAttribute("translate")).toBe("no");
    expect(readout.classList.contains("notranslate")).toBe(true);
    for (const size of [70, 96, 44]) {
      fireEvent.change(slider, { target: { value: String(size) } });
      expect(readout.childNodes).toHaveLength(1);
      expect(readout.firstChild?.nodeValue).toBe(`${size}px`);
      expect(preview.getAttribute("data-size")).toBe(String(size));
    }
    await act(() => vi.advanceTimersByTimeAsync(249));
    expect(save).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(save).toHaveBeenCalledExactlyOnceWith(
      "token",
      expect.objectContaining({ size: 44 }),
    );
  });

  it("shows the API rejection beside retry and resends the rolled-back size", async () => {
    vi.useFakeTimers();
    const save = vi.mocked(saveGlobalAgentAvatar);
    save.mockRejectedValueOnce(
      new ApiApplicationError("application_error", "Invalid request body", 400),
    );
    render(
      <AgentAvatarSettingsSection
        initialConfig={DEFAULT_AGENT_AVATAR_CONFIG}
        accessToken="token"
      />,
    );
    const slider = screen.getByRole<HTMLInputElement>("slider", {
      name: "画布头像大小",
    });
    fireEvent.change(slider, { target: { value: "96" } });
    expect(slider.value).toBe("96");
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(slider.value).toBe("56");
    const retry = screen.getByRole("button", { name: "重试" });
    expect(retry.parentElement?.querySelector("output")?.textContent).toContain(
      "服务拒绝了头像设置（HTTP 400）",
    );
    await act(async () => fireEvent.click(retry));
    expect(save).toHaveBeenLastCalledWith("token", {
      ...DEFAULT_AGENT_AVATAR_CONFIG,
      size: 96,
    });
    expect(slider.value).toBe("96");
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("debounces color changes and keeps a failed selection available to retry", async () => {
    vi.useFakeTimers();
    const save = vi.mocked(saveGlobalAgentAvatar);
    save.mockRejectedValueOnce(new Error("offline"));
    render(
      <AgentAvatarSettingsSection
        initialConfig={DEFAULT_AGENT_AVATAR_CONFIG}
        accessToken="token"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "自定义颜色" }));
    fireEvent.click(screen.getByRole("button", { name: "test picker drag" }));
    await act(() => vi.advanceTimersByTimeAsync(200));
    fireEvent.click(screen.getByRole("button", { name: "test picker drag" }));
    await act(() => vi.advanceTimersByTimeAsync(249));
    expect(save).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(save).toHaveBeenCalledOnce();
    expect(screen.getByText("offline")).toBeTruthy();
    expect(screen.getByRole("button", { name: "恢复默认外观" })).toHaveProperty(
      "disabled",
      true,
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "重试" })),
    );
    expect(save).toHaveBeenLastCalledWith("token", {
      ...DEFAULT_AGENT_AVATAR_CONFIG,
      color: "#112233",
    });
    expect(screen.getByText("已同步到所有画布")).toBeTruthy();
  });

  it("uses the selected shape color and clears stale hex errors without redundant saves", async () => {
    const save = vi.mocked(saveGlobalAgentAvatar);
    render(
      <AgentAvatarSettingsSection
        initialConfig={DEFAULT_AGENT_AVATAR_CONFIG}
        accessToken="token"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "自定义颜色" }));
    const picker = screen.getByRole("button", { name: "test picker drag" });
    expect(picker.getAttribute("data-color")).toBe("#F4F2FA");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "猫咪" })),
    );
    expect(picker.getAttribute("data-color")).toBe("#EAA06F");

    const hex = screen.getByRole("textbox", { name: "Hex 颜色" });
    fireEvent.change(hex, { target: { value: "#12" } });
    fireEvent.blur(hex);
    expect(screen.getByRole("alert")).toBeTruthy();
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "选择颜色 #7C3AED" })),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    const saveCount = save.mock.calls.length;
    fireEvent.change(hex, { target: { value: "#7C3AED" } });
    await act(async () => fireEvent.blur(hex));
    expect(save).toHaveBeenCalledTimes(saveCount);
  });

  it("flushes a debounced size change if the settings section unmounts", async () => {
    const save = vi.mocked(saveGlobalAgentAvatar);
    const rendered = render(
      <AgentAvatarSettingsSection
        initialConfig={DEFAULT_AGENT_AVATAR_CONFIG}
        accessToken="token"
      />,
    );
    fireEvent.change(screen.getByRole("slider", { name: "画布头像大小" }), {
      target: { value: "88" },
    });
    await act(async () => rendered.unmount());
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        "token",
        expect.objectContaining({ size: 88 }),
      ),
    );
  });

  it("keeps a newer local selection visible while an older save completes", async () => {
    vi.useFakeTimers();
    const save = vi.mocked(saveGlobalAgentAvatar);
    const cat = { ...DEFAULT_AGENT_AVATAR_CONFIG, type: "cat" as const };
    let confirm: (() => void) | undefined;
    save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          confirm = () => resolve(cat);
        }),
    );
    render(
      <AgentAvatarSettingsSection
        initialConfig={DEFAULT_AGENT_AVATAR_CONFIG}
        accessToken="token"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "猫咪" }));
    fireEvent.change(screen.getByRole("slider", { name: "画布头像大小" }), {
      target: { value: "80" },
    });
    await act(async () => confirm?.());
    expect(screen.getByText("80px")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(save).toHaveBeenLastCalledWith("token", { ...cat, size: 80 });
  });
});
