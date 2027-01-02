import "@testing-library/jest-dom/vitest";
import { AppShell, BeforeLeaveContext } from "@/components/app-shell";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useContext, useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({
  pathname: "/home",
  push: vi.fn(),
  error: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light", setTheme: vi.fn() }),
}));
vi.mock("@/components/toast", () => ({
  useToast: () => ({ error: navigation.error }),
}));

afterEach(() => {
  cleanup();
  navigation.pathname = "/home";
  vi.clearAllMocks();
});

it.each([
  "/home",
  "/projects",
  "/projects/folder",
  "/workflow",
  "/skills",
  "/settings",
])(
  "keeps the same sidebar and marks the active destination at %s",
  (pathname) => {
    const view = render(
      <AppShell>
        <p>Home</p>
      </AppShell>,
    );
    const sidebar = screen.getByLabelText("Sidebar");
    navigation.pathname = pathname;
    view.rerender(
      <AppShell>
        <p>Next page</p>
      </AppShell>,
    );
    expect(screen.getByLabelText("Sidebar")).toBe(sidebar);
    expect(view.container.querySelectorAll("aside")).toHaveLength(1);
    const expected =
      pathname === "/workflow" ? "/projects" : `/${pathname.split("/")[1]}`;
    for (const nav of [
      sidebar,
      screen.getByRole("navigation", { name: "Main navigation" }),
    ]) {
      const active = nav.querySelectorAll('[aria-current="page"]');
      expect(active).toHaveLength(1);
      expect(active[0]).toHaveAttribute("href", expected);
    }
    expect(screen.getByRole("main")).toHaveTextContent("Next page");
  },
);

function Canvas({ flush }: { flush: () => Promise<void> }) {
  const ref = useContext(BeforeLeaveContext);
  useEffect(() => {
    if (!ref) throw new Error("Missing shell save guard");
    ref.current = flush;
    return () => {
      ref.current = null;
    };
  }, [ref, flush]);
  return <p>Canvas</p>;
}

it("waits for the existing canvas save before navigating", async () => {
  let finish!: () => void;
  const flush = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  render(
    <AppShell>
      <Canvas flush={flush} />
    </AppShell>,
  );
  const link = within(screen.getByLabelText("Sidebar")).getByRole("link", {
    name: "Home",
  });
  fireEvent.click(link);
  expect(flush).toHaveBeenCalledOnce();
  expect(navigation.push).not.toHaveBeenCalled();
  finish();
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith("/home"));
});

it("keeps the canvas open and reports a failed save", async () => {
  render(
    <AppShell>
      <Canvas
        flush={async () => {
          throw new Error("图片正在上传");
        }}
      />
    </AppShell>,
  );
  fireEvent.click(
    within(screen.getByLabelText("Sidebar")).getByRole("link", {
      name: "Projects",
    }),
  );
  await waitFor(() =>
    expect(navigation.error).toHaveBeenCalledWith("图片正在上传"),
  );
  expect(navigation.push).not.toHaveBeenCalled();
  expect(screen.getByRole("main")).toHaveTextContent("Canvas");
});
