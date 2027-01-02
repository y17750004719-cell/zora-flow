import "@testing-library/jest-dom/vitest";
import { AppSidebar } from "@/components/app-sidebar";
import { ThemeToggleButton } from "@/components/theme-toggle-button";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const theme = vi.hoisted(() => ({
  resolvedTheme: "light" as string | undefined,
  setTheme: vi.fn(),
}));
vi.mock("next-themes", () => ({ useTheme: () => theme }));
vi.mock("next/navigation", () => ({ usePathname: () => "/home" }));

beforeEach(() => {
  theme.resolvedTheme = "light";
  theme.setTheme.mockClear();
});
afterEach(cleanup);

it.each([
  ["light", "切换到夜间模式", "dark"],
  ["dark", "切换到日间模式", "light"],
])(
  "offers the opposite of the resolved %s theme",
  async (current, label, next) => {
    theme.resolvedTheme = current;
    const user = userEvent.setup();
    render(<ThemeToggleButton />);
    const button = screen.getByRole("button", { name: label });
    expect(button).toHaveAttribute("title", label);
    await user.click(button);
    expect(theme.setTheme).toHaveBeenCalledExactlyOnceWith(next);
  },
);

it("supports keyboard activation and updates the action after a theme change", async () => {
  const user = userEvent.setup();
  const view = render(<ThemeToggleButton />);
  await user.tab();
  expect(screen.getByRole("button")).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(theme.setTheme).toHaveBeenLastCalledWith("dark");

  theme.resolvedTheme = "dark";
  view.rerender(<ThemeToggleButton />);
  expect(screen.getByRole("button", { name: "切换到日间模式" })).toHaveFocus();
  await user.keyboard(" ");
  expect(theme.setTheme).toHaveBeenLastCalledWith("light");
  expect(theme.setTheme).toHaveBeenCalledTimes(2);
});

it("renders identical server placeholders before the stored theme is available", () => {
  const markup = renderToString(<ThemeToggleButton />);
  theme.resolvedTheme = "dark";
  expect(renderToString(<ThemeToggleButton />)).toBe(markup);
  expect(markup).toContain('aria-hidden="true"');
  expect(markup).not.toContain("<button");
});

it("keeps desktop and mobile settings links beside independent theme buttons", () => {
  const view = render(<AppSidebar />);
  const desktop = view.container.querySelector("aside");
  expect(desktop).not.toBeNull();
  if (!desktop) throw new Error("Missing desktop sidebar");
  const desktopUi = within(desktop);
  const avatar = desktopUi.getByRole("link", { name: "Zora" });
  expect(avatar).toHaveAttribute("href", "/home");
  expect(avatar).toHaveAttribute("title", "Zora");
  expect(desktopUi.queryByRole("button", { name: "展开侧栏" })).toBeNull();
  const toggle = desktopUi.getByRole("button", {
    name: "切换到夜间模式",
  });
  expect(toggle.previousElementSibling).toHaveAttribute(
    "href",
    "/settings?tab=providers",
  );
  expect(toggle.nextElementSibling).toHaveAttribute("href", "/settings");

  const mobile = screen.getByRole("navigation", { name: "Main navigation" });
  const mobileToggle = within(mobile).getByRole("button", {
    name: "切换到夜间模式",
  });
  expect(mobileToggle.previousElementSibling).toHaveAttribute(
    "href",
    "/skills",
  );
  expect(mobileToggle.nextElementSibling).toHaveAttribute("href", "/settings");
});
