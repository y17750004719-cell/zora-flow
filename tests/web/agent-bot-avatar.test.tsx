import {
  AgentAvatarShapeGlyph,
  AgentBotAvatar,
  resolveCanvasSurfaceTheme,
} from "@/components/agent-bot-avatar";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

const motion = vi.hoisted(() => ({ reduced: false }));
vi.mock("@/components/ui/motif/use-prefers-reduced-motion", () => ({
  usePrefersReducedMotion: () => motion.reduced,
}));
vi.mock("bot-avatars", async () => {
  const { createElement } = await import("react");
  const shapes = { ghost: "M0 0", triangle: "M0 0" };
  return {
    BotAvatar: (props: Record<string, unknown>) =>
      createElement("canvas", {
        ref: props.ref,
        "data-state": props.state,
        "data-paused": props.paused,
        "data-theme": props.theme,
        "aria-hidden": props["aria-hidden"],
      }),
    autoInk: () => "#000000",
    botAvatarPalette: { ghost: "#F4F2FA", triangle: "#DC48FF" },
    botAvatarParts: {},
    botAvatarShapes: shapes,
    botAvatarPresets: {
      ghost: { faceX: 50, faceY: 48, faceScale: 0.95 },
      triangle: { faceX: 50, faceY: 61, faceScale: 0.9 },
    },
    luminance: (color: string) => (color === "#000000" ? 0 : 1),
  };
});

afterEach(() => {
  cleanup();
  motion.reduced = false;
  vi.restoreAllMocks();
});

it("resolves canvas backgrounds and falls back to the resolved theme", () => {
  expect(resolveCanvasSurfaceTheme("#000000", "light")).toBe("dark");
  expect(resolveCanvasSurfaceTheme("#FFFFFF", "dark")).toBe("light");
  expect(resolveCanvasSurfaceTheme("invalid", "dark")).toBe("dark");
  expect(resolveCanvasSurfaceTheme(undefined, "light")).toBe("light");
});

it("forwards preview clicks and preserves paused and decorative semantics", () => {
  motion.reduced = true;
  const canvasClick = vi.spyOn(HTMLCanvasElement.prototype, "click");
  render(
    <AgentBotAvatar
      config={DEFAULT_AGENT_AVATAR_CONFIG}
      state="working"
      size={56}
      paused
      surfaceTheme="dark"
      decorative
      previewClickTarget
    />,
  );
  const canvas = document.querySelector("canvas");
  expect(canvas?.dataset.state).toBe("working");
  expect(canvas?.dataset.paused).toBe("true");
  expect(canvas?.dataset.theme).toBe("dark");
  expect(canvas?.getAttribute("aria-hidden")).toBe("true");
  fireEvent.click(
    screen.getByRole("button", { name: "播放 Agent 助手点击动效" }),
  );
  expect(canvasClick).toHaveBeenCalledOnce();
});

it("positions thumbnail eyes using each avatar preset face geometry", () => {
  const { rerender } = render(<AgentAvatarShapeGlyph type="ghost" />);
  expect(document.querySelector("circle")?.getAttribute("cy")).toBe("43.25");
  rerender(<AgentAvatarShapeGlyph type="triangle" />);
  expect(document.querySelector("circle")?.getAttribute("cy")).toBe("56.5");
});
