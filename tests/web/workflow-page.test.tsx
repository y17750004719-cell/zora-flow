// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import WorkflowPage from "@/app/workflow/page";
import { BeforeLeaveContext } from "@/components/app-shell";
import {
  AGENT_AVATAR_CHANNEL,
  readCachedAgentAvatar,
} from "@/lib/agent-avatar-sync";
import { notifyModelDirectoryChanged } from "@/lib/model-directory-sync";
import { imageActionsChannel } from "@/lib/server-api";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";

const api = vi.hoisted(() => ({
  fetchImageModels: vi.fn(),
  midjourneyRequest: vi.fn(),
  fetchModels: vi.fn(),
  fetchVideoModels: vi.fn(),
  fetchWorkspaceSettings: vi.fn(),
  fetchWorkflowCanvas: vi.fn(),
  fetchProject: vi.fn(),
}));
const view = vi.hoisted(() =>
  vi.fn((_props: unknown) => <div data-testid="canvas-view" />),
);
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/lib/midjourney-api", () => ({
  midjourneyRequest: api.midjourneyRequest,
}));
vi.mock("@/lib/server-api", () => ({
  ...api,
  imageActionsChannel: "image-actions",
}));
vi.mock("@/components/workflow/workflow-canvas", () => ({
  WorkflowCanvasView: view,
}));
vi.mock("@/components/toast", () => ({ useToast: () => toast }));
vi.mock("@/components/app-shell", async () => {
  const { createContext } = await import("react");
  return {
    BeforeLeaveContext: createContext<{
      current: (() => Promise<void>) | null;
    } | null>(null),
  };
});
vi.mock("@/lib/auth-context", () => ({
  useAuth: () => ({ session: { access_token: "fixture" }, loading: false }),
}));
vi.mock("@/hooks/use-websocket", () => ({ useWebSocket: () => undefined }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams({ id: "canvas" }),
}));

const detail = {
  canvas: { id: "canvas", name: "Canvas", projectId: "project" },
};
const images = [{ id: "initial-image" }];
const videos = [{ id: "initial-video" }];
const imageActions = {
  upscale: { type: "model", connectionId: "fixture", modelId: "initial" },
};
const channels = new Map<string, EventTarget>();
class Channel extends EventTarget {
  constructor(name: string) {
    super();
    channels.set(name, this);
  }
  close() {}
  postMessage() {}
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("BroadcastChannel", Channel);
  view.mockImplementation(() => <div data-testid="canvas-view" />);
  api.fetchWorkflowCanvas.mockResolvedValue(detail);
  api.fetchProject.mockResolvedValue({ project: { name: "Project" } });
  api.fetchImageModels.mockResolvedValue({ models: images });
  api.fetchVideoModels.mockResolvedValue({ models: videos });
  api.midjourneyRequest.mockResolvedValue({ connections: [] });
  api.fetchModels.mockResolvedValue({ models: [] });
  api.fetchWorkspaceSettings.mockResolvedValue({
    settings: {
      imageActions,
      agentAvatar: {
        type: "ghost",
        shading: "fabric",
        color: null,
        face: "eyes",
        hat: "none",
        glasses: "none",
      },
    },
  });
});

afterEach(() => {
  cleanup();
  channels.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps the initial image catalog and settings when concurrent refreshes fail", async () => {
  let resolveCanvas!: (value: typeof detail) => void;
  api.fetchWorkflowCanvas.mockReturnValueOnce(
    new Promise<typeof detail>((resolve) => {
      resolveCanvas = resolve;
    }),
  );
  const newerVideos = [{ id: "newer-video" }];
  render(<WorkflowPage />);
  expect(api.fetchImageModels).toHaveBeenCalledOnce();

  api.fetchImageModels.mockRejectedValueOnce(new Error("catalog unavailable"));
  api.fetchVideoModels.mockResolvedValueOnce({ models: newerVideos });
  api.fetchWorkspaceSettings.mockRejectedValueOnce(
    new Error("settings unavailable"),
  );
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  await act(async () => fireEvent.focus(window));
  expect(api.fetchImageModels).toHaveBeenCalledTimes(2);
  expect(api.fetchWorkspaceSettings).toHaveBeenCalledTimes(2);

  await act(async () => resolveCanvas(detail));
  await screen.findByTestId("canvas-view");
  expect(view.mock.lastCall?.[0]).toMatchObject({
    imageModels: images,
    videoModels: newerVideos,
    imageActions,
  });
});

it("refreshes once on focus and only reads the changed domain on broadcast", async () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  render(<WorkflowPage />);
  await screen.findByTestId("canvas-view");

  await act(async () => {
    fireEvent(document, new Event("visibilitychange"));
    fireEvent.focus(window);
  });
  expect(api.fetchImageModels).toHaveBeenCalledTimes(2);
  expect(api.fetchVideoModels).toHaveBeenCalledTimes(2);
  expect(api.fetchWorkspaceSettings).toHaveBeenCalledTimes(2);

  const channel = channels.get(imageActionsChannel);
  expect(channel).toBeDefined();
  await act(async () => channel?.dispatchEvent(new Event("message")));
  expect(api.fetchWorkspaceSettings).toHaveBeenCalledTimes(3);
  expect(api.fetchImageModels).toHaveBeenCalledTimes(2);
  expect(api.fetchVideoModels).toHaveBeenCalledTimes(2);

  await act(async () => notifyModelDirectoryChanged());
  expect(api.fetchImageModels).toHaveBeenCalledTimes(3);
  expect(api.fetchVideoModels).toHaveBeenCalledTimes(3);
  expect(api.fetchModels).toHaveBeenCalledTimes(3);
  expect(api.fetchWorkspaceSettings).toHaveBeenCalledTimes(3);
});

it("applies the latest chat catalog and default while the initial model request is pending", async () => {
  const stale = { models: [{ id: "stale" }], defaultModel: "stale" };
  const latest = { models: [{ id: "latest" }], defaultModel: "latest" };
  api.midjourneyRequest.mockResolvedValueOnce({ connections: [] });
  api.midjourneyRequest.mockImplementationOnce(() => new Promise(() => {}));
  let resolveStale: (catalog: typeof stale) => void = () => {};
  api.fetchModels
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStale = resolve;
      }),
    )
    .mockResolvedValue(latest);
  render(<WorkflowPage />);
  await act(async () => notifyModelDirectoryChanged());
  await act(async () => resolveStale(stale));
  await screen.findByTestId("canvas-view");
  expect(api.fetchModels).toHaveBeenNthCalledWith(1, "fixture");
  expect(view.mock.lastCall?.[0]).toMatchObject({
    chatModels: latest.models,
    defaultChatModel: latest.defaultModel,
  });
});

it("passes the initial avatar and applies same-page avatar broadcasts", async () => {
  render(<WorkflowPage />);
  await screen.findByTestId("canvas-view");
  expect(view.mock.lastCall?.[0]).toMatchObject({
    agentAvatar: { type: "ghost" },
  });
  await act(async () =>
    window.dispatchEvent(
      new CustomEvent(AGENT_AVATAR_CHANNEL, {
        detail: {
          kind: "avatar",
          config: {
            type: "cat",
            shading: "flat",
            color: null,
            face: "mouth",
            hat: "crown",
            glasses: "round",
          },
        },
      }),
    ),
  );
  expect(view.mock.lastCall?.[0]).toMatchObject({
    agentAvatar: { type: "cat", shading: "flat" },
  });
});

it("does not let an older settings response overwrite a newer avatar broadcast", async () => {
  let resolveSettings!: (value: {
    settings: {
      imageActions: typeof imageActions;
      agentAvatar: typeof DEFAULT_AGENT_AVATAR_CONFIG;
    };
  }) => void;
  api.fetchWorkspaceSettings.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveSettings = resolve;
    }),
  );
  render(<WorkflowPage />);
  const broadcast = {
    ...DEFAULT_AGENT_AVATAR_CONFIG,
    type: "cat" as const,
    hat: "crown" as const,
  };
  await act(async () =>
    window.dispatchEvent(
      new CustomEvent(AGENT_AVATAR_CHANNEL, {
        detail: { kind: "avatar", config: broadcast },
      }),
    ),
  );
  await act(async () =>
    resolveSettings({
      settings: {
        imageActions,
        agentAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
      },
    }),
  );
  await screen.findByTestId("canvas-view");
  expect(view.mock.lastCall?.[0]).toMatchObject({ agentAvatar: broadcast });
  expect(readCachedAgentAvatar()).toEqual(broadcast);
});

it("reports a navigation error when the canvas leave guard rejects", async () => {
  const rejectLeave = async () => {
    throw new Error("Canvas save was rejected");
  };
  render(
    <BeforeLeaveContext.Provider value={{ current: rejectLeave }}>
      <WorkflowPage />
    </BeforeLeaveContext.Provider>,
  );
  await screen.findByTestId("canvas-view");
  const props = view.mock.lastCall?.[0] as {
    openAgentAvatarSettings: () => Promise<void>;
  };
  await act(async () => props.openAgentAvatarSettings());
  expect(toast.error).toHaveBeenCalledWith("Canvas save was rejected");
});

it("opens a usable canvas while optional MJ connections hang and ignores a late initial response", async () => {
  let resolveInitial!: (value: {
    connections: {
      connectionId: string;
      displayName: string;
      defaultSpeedMode: string;
    }[];
  }) => void;
  api.midjourneyRequest.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveInitial = resolve;
    }),
  );
  render(<WorkflowPage />);
  await screen.findByTestId("canvas-view");
  api.midjourneyRequest.mockResolvedValueOnce({
    connections: [
      { connectionId: "new", displayName: "new", defaultSpeedMode: "fast" },
    ],
  });
  await act(async () => {
    notifyModelDirectoryChanged();
  });
  await act(async () => {
    resolveInitial({
      connections: [
        { connectionId: "old", displayName: "old", defaultSpeedMode: "fast" },
      ],
    });
  });
  const props = view.mock.lastCall?.[0] as {
    midjourneyConnections?: { connectionId: string }[];
  };
  expect(props.midjourneyConnections).toEqual([
    { connectionId: "new", displayName: "new", defaultSpeedMode: "fast" },
  ]);
});
