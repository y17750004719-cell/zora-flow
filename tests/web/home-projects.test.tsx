// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  fetchProjects: vi.fn(),
  create: vi.fn(),
  fillPrompt: vi.fn(),
  confirmDelete: vi.fn(),
  cancelDelete: vi.fn(),
  pendingId: null as string | null,
  session: { access_token: "token" } as { access_token: string } | null,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("framer-motion", () => ({
  motion: new Proxy({}, { get: () => "div" }),
}));
vi.mock("@/lib/auth-context", () => ({
  useAuth: () => ({ session: state.session }),
}));
vi.mock("@/lib/server-api", () => ({ fetchProjects: state.fetchProjects }));
vi.mock("@/hooks/use-create-project", () => ({
  useCreateProject: () => ({ create: state.create, creating: false }),
}));
vi.mock("@/hooks/use-delete-project", () => ({
  useDeleteProject: () => ({
    pendingId: state.pendingId,
    deleting: false,
    requestDelete: vi.fn(),
    confirmDelete: state.confirmDelete,
    cancelDelete: state.cancelDelete,
  }),
}));
vi.mock("@/hooks/use-image-attachments", () => ({
  useImageAttachments: () => ({
    attachments: [],
    readyAttachments: [],
    isUploading: false,
    addFiles: vi.fn(),
    removeAttachment: vi.fn(),
    clearAll: vi.fn(),
  }),
}));
vi.mock("@/components/home-prompt", async () => {
  const { useImperativeHandle } = await import("react");
  return {
    HomePrompt: ({
      onSubmit,
      ref,
    }: {
      onSubmit(prompt: string): void;
      ref: React.Ref<{ fill(prompt: string): void }>;
    }) => {
      useImperativeHandle(ref, () => ({ fill: state.fillPrompt }));
      return (
        <button type="button" onClick={() => onSubmit("make a poster")}>
          submit prompt
        </button>
      );
    },
  };
});
vi.mock("@/components/icons/zora-logo", () => ({ ZoraLogo: () => null }));
vi.mock("@/components/loading-screen", () => ({ LoadingScreen: () => null }));
vi.mock("@/components/skeletons/home-skeleton", () => ({
  HomeProjectsSkeleton: () => <div>projects loading</div>,
}));

import HomePage from "@/app/(workspace)/home/page";
import * as discoveryLibrary from "@/lib/home-discovery-library";
import * as exampleLibrary from "@/lib/home-example-library";

const project = {
  id: "project-1",
  name: "Poster",
  updatedAt: "2026-10-18T00:00:00.000Z",
  thumbnailUrl: null,
  primaryCanvas: { id: "canvas-1" },
};

afterEach(() => {
  cleanup();
  state.session = { access_token: "token" };
  state.pendingId = null;
  vi.resetAllMocks();
});

describe("home recent projects recovery", () => {
  it("shows an error and retries after the first request fails", async () => {
    state.fetchProjects.mockRejectedValueOnce(new Error("Failed to fetch"));
    state.fetchProjects.mockResolvedValueOnce({ projects: [project] });
    render(<HomePage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "最近项目加载失败",
    );
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("Poster")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the existing list when a later request fails", async () => {
    state.fetchProjects.mockResolvedValueOnce({ projects: [project] });
    state.fetchProjects.mockRejectedValueOnce(new Error("Failed to fetch"));
    render(<HomePage />);
    expect(await screen.findByText("Poster")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "刷新最近项目" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Poster")).toBeInTheDocument();
  });

  it("waits for an access token before starting the initial request", async () => {
    state.session = null;
    state.fetchProjects.mockResolvedValue({ projects: [project] });
    const view = render(<HomePage />);
    expect(state.fetchProjects).not.toHaveBeenCalled();
    state.session = { access_token: "token" };
    view.rerender(<HomePage />);
    await waitFor(() =>
      expect(state.fetchProjects).toHaveBeenCalledWith("token"),
    );
    expect(await screen.findByText("Poster")).toBeInTheDocument();
  });

  it("retries the initial request after StrictMode remount without accepting stale data", async () => {
    const freshProject = { ...project, id: "project-2", name: "Fresh" };
    const staleProject = { ...project, id: "project-3", name: "Stale" };
    let resolveFirstRequest: (value: { projects: (typeof project)[] }) => void =
      () => {};
    state.fetchProjects.mockResolvedValue({ projects: [freshProject] });
    state.fetchProjects.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstRequest = resolve;
        }),
    );
    state.fetchProjects.mockResolvedValueOnce({ projects: [freshProject] });

    render(
      <StrictMode>
        <HomePage />
      </StrictMode>,
    );

    expect(state.fetchProjects).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Fresh")).toBeInTheDocument();
    expect(screen.queryByText("projects loading")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新最近项目" })).toBeEnabled();

    await act(async () => {
      resolveFirstRequest({ projects: [staleProject] });
    });

    expect(screen.getByText("Fresh")).toBeInTheDocument();
    expect(screen.queryByText("Stale")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "刷新最近项目" }));
    expect(state.fetchProjects).toHaveBeenCalledTimes(3);
  });
});

it("uses the local example and discovery data while starting home projects", async () => {
  state.fetchProjects.mockResolvedValue({ projects: [project] });
  render(<HomePage />);
  expect(await screen.findByText("最近项目")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "submit prompt" }));
  expect(state.create).toHaveBeenCalledWith({ prompt: "make a poster" });
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  expect(state.fillPrompt).toHaveBeenCalledWith(
    expect.stringContaining("Bauhaus"),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "The ART & Cultural Arts Center" }),
  );
  expect(state.create).toHaveBeenLastCalledWith({
    prompt: expect.stringContaining("文化艺术中心"),
  });
});

it.each(["examples", "discovery"] as const)(
  "keeps the other home section visible when %s fails to load",
  async (failed) => {
    state.fetchProjects.mockResolvedValue({ projects: [project] });
    const examples = vi.spyOn(exampleLibrary, "loadHomeExampleCategories");
    const discovery = vi.spyOn(discoveryLibrary, "loadHomeDiscoveryCategories");
    const failure = new Error("Seed chunk unavailable");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    (failed === "examples" ? examples : discovery).mockRejectedValueOnce(
      failure,
    );

    try {
      const { rerender } = render(<HomePage />);
      const exampleButton = { name: "Design" };
      const discoveryButton = { name: "The ART & Cultural Arts Center" };
      const [visible, absent] =
        failed === "examples"
          ? [discoveryButton, exampleButton]
          : [exampleButton, discoveryButton];
      expect(await screen.findByRole("button", visible)).toBeVisible();
      expect(screen.queryByRole("button", absent)).toBeNull();
      expect(await screen.findByText("Poster")).toBeVisible();
      expect(warn).toHaveBeenCalledWith(
        `[home] failed to load ${failed}`,
        failure,
      );

      state.session = { access_token: "refreshed" };
      rerender(<HomePage />);
      expect(examples).toHaveBeenCalledTimes(1);
      expect(discovery).toHaveBeenCalledTimes(1);
    } finally {
      examples.mockRestore();
      discovery.mockRestore();
      warn.mockRestore();
    }
  },
);

it("forwards the delete dialog's confirm and cancel actions", async () => {
  state.pendingId = "project-1";
  state.fetchProjects.mockResolvedValue({ projects: [project] });
  render(<HomePage />);
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "移入回收站" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(state.confirmDelete).toHaveBeenCalledWith(false);
  expect(state.cancelDelete).toHaveBeenCalled();
});
