import "@testing-library/jest-dom/vitest";
import { DesignAppsSection } from "@/components/settings/design-apps-section";
import {
  DesignAppsProvider,
  useDesignApps,
} from "@/lib/design-apps/design-apps-context";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { DesignAppInfo } from "@zora/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  fetchDesignApps: vi.fn(),
  installDesignApp: vi.fn(),
  verifyDesignApp: vi.fn(),
  setDesignAppEnabled: vi.fn(),
}));
const editor = vi.hoisted(() => ({
  hasLiveInstance: false,
  releaseInstance: vi.fn(),
}));
vi.mock("@/lib/design-apps/api", () => api);
vi.mock("@/lib/open-pencil/open-pencil-context", () => ({
  useOpenPencil: () => null,
}));
vi.mock("@/lib/photocraft/photocraft-context", () => ({
  usePhotoCraft: () => editor,
}));

const photoCraft: DesignAppInfo = {
  id: "photocraft",
  enabled: true,
  state: "running",
  port: 19443,
  url: "http://127.0.0.1:19443/",
  version: "v0.20.2",
  releaseTag: "photocraft-web-v0.20.2",
  upstreamCommit: "9".repeat(40),
  shortCommit: "9999999",
  fileCount: 24,
  totalBytes: 48_400_545,
  capabilities: ["分层图像精修"],
  license: "Atelier MIT",
  directoryOverride: null,
  portOverride: null,
  integrity: "passed",
  install: null,
};
const openPencil: DesignAppInfo = {
  ...photoCraft,
  id: "open-pencil",
  port: 19442,
};
const navigate = vi.fn(async () => {});

function show() {
  function DisabledCard() {
    const apps = useDesignApps();
    return (
      <button
        type="button"
        onClick={() => void apps?.explainDisabled("photocraft")}
      >
        已有作品
      </button>
    );
  }
  const { container } = render(
    <DesignAppsProvider navigate={navigate}>
      <DesignAppsSection token="local" focusApp="photocraft" />
      <DisabledCard />
    </DesignAppsProvider>,
  );
  return async () => {
    await screen.findByRole("heading", { name: "PhotoCraft" });
    const card = container.querySelector<HTMLElement>(
      '[data-design-app="photocraft"]',
    );
    if (!card) throw new Error("PhotoCraft settings card missing");
    return within(card);
  };
}

beforeEach(() => {
  api.fetchDesignApps.mockResolvedValue([openPencil, photoCraft]);
  editor.hasLiveInstance = false;
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("keeps custom sources visible, verifies integrity and blocks installation", async () => {
  const external = { ...photoCraft, directoryOverride: "/tmp/custom-editor" };
  api.fetchDesignApps.mockResolvedValue([openPencil, external]);
  api.verifyDesignApp.mockResolvedValue(external);
  const section = await show()();
  expect(
    section.getByText("ZORA_PHOTOCRAFT_DIR = /tmp/custom-editor"),
  ).toBeVisible();
  expect(section.getByRole("button", { name: "修复 / 重装" })).toBeDisabled();
  expect(section.getByRole("button", { name: "释放内存" })).toBeDisabled();
  fireEvent.click(section.getByRole("button", { name: "校验完整性" }));
  expect(await section.findByText("完整性校验通过。")).toBeVisible();
});

it("waits for the editor close guard before sending the disable request", async () => {
  editor.hasLiveInstance = true;
  editor.releaseInstance
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  api.setDesignAppEnabled.mockResolvedValue({
    ...photoCraft,
    enabled: false,
    state: "disabled",
    url: null,
  });
  const section = await show()();
  expect(section.getByRole("button", { name: "释放内存" })).toBeEnabled();
  const toggle = section.getByRole("switch");
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toBeEnabled());
  expect(api.setDesignAppEnabled).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(api.setDesignAppEnabled).toHaveBeenCalledOnce();
  expect(api.setDesignAppEnabled).toHaveBeenCalledWith(
    "local",
    "photocraft",
    false,
  );
});

it("shows a neutral disabled prompt and navigates to the matching settings card", async () => {
  await show()();
  fireEvent.click(screen.getByRole("button", { name: "已有作品" }));
  const dialog = await screen.findByRole("dialog", {
    name: "PhotoCraft 已停用",
  });
  expect(dialog).toHaveClass("[--ring:var(--foreground)]");
  fireEvent.click(
    within(dialog).getByRole("button", { name: "前往设置重新启用" }),
  );
  await waitFor(() =>
    expect(navigate).toHaveBeenCalledWith(
      "/settings?tab=design-apps&app=photocraft",
    ),
  );
});

it("polls a requested installation until the checked bundle is running", async () => {
  const missing = {
    ...photoCraft,
    integrity: "missing",
    state: "missing_bundle",
    fileCount: null,
    totalBytes: null,
  };
  api.fetchDesignApps
    .mockResolvedValueOnce([openPencil, missing])
    .mockResolvedValue([
      openPencil,
      {
        ...photoCraft,
        install: { state: "succeeded", message: "运行包已安装，服务已就绪。" },
      },
    ]);
  api.installDesignApp.mockResolvedValue({
    ...missing,
    state: "installing",
    install: { state: "installing", message: "正在下载…" },
  });
  const section = await show()();
  expect(section.getByText("缺少运行包")).toBeVisible();
  fireEvent.click(section.getByRole("button", { name: "安装运行包" }));
  expect(await section.findByText("正在下载…")).toBeVisible();
  expect(
    await section.findByText(
      "运行包已安装，服务已就绪。",
      {},
      { timeout: 2000 },
    ),
  ).toBeVisible();
  expect(section.getByText("运行中")).toBeVisible();
});

it.each([
  ["invalid_bundle", "运行包异常"],
  ["server_unavailable", "服务不可用"],
])("shows the %s status and permits retry", async (state, label) => {
  api.fetchDesignApps.mockResolvedValue([openPencil, { ...photoCraft, state }]);
  const section = await show()();
  expect(section.getByText(label)).toBeVisible();
  expect(section.getByRole("button", { name: "修复 / 重装" })).toBeEnabled();
});
