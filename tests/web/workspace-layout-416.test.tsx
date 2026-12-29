// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import WorkspaceLayout from "@/app/(workspace)/layout";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
vi.mock("@/components/page-transition", () => ({
  PageTransition: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
it("retains the layout wrapper without the static avatar", () => {
  const { container } = render(
    <WorkspaceLayout>
      <main>Canvas</main>
    </WorkspaceLayout>,
  );
  expect(screen.getByRole("main")).toHaveTextContent("Canvas");
  expect(container.firstElementChild).toHaveClass("relative", "h-full");
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector(".absolute")).toBeNull();
});
