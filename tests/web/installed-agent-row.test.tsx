import { InstalledAgentRow } from "@/components/settings/agent-center/installed-agent-row";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AgentCatalogItem, AgentConfig } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";
afterEach(cleanup);
it("syncs editable drafts when refreshed config changes", () => {
  const config = {
    enabled: true,
    binaryPath: "/old",
    workspaceDir: "/old-dir",
    defaultModel: "old-model",
    permissionMode: "workspace",
    defaultReasoningEffort: "default",
    activeAccountId: "system",
    accounts: [],
  } as AgentConfig;
  const props = {
    item: {
      id: "codex",
      name: "Codex",
      version: "1",
      distribution: {},
    } as AgentCatalogItem,
    config,
    detection: { id: "codex", sources: [] },
    token: "fixture",
    globalPermission: "safe" as const,
    onPatch: vi.fn(),
    onUpdate: vi.fn(),
    onUninstall: vi.fn(),
    onAccounts: vi.fn(),
  };
  const view = render(<InstalledAgentRow {...props} />);
  fireEvent.click(screen.getByRole("button", { name: /Codex.*已检测/ }));
  expect(screen.getByDisplayValue("/old")).toBeTruthy();
  view.rerender(
    <InstalledAgentRow
      {...props}
      config={{
        ...config,
        binaryPath: "/new",
        workspaceDir: "/new-dir",
        defaultModel: "new-model",
      }}
    />,
  );
  expect(screen.getByDisplayValue("/new")).toBeTruthy();
  expect(screen.getByDisplayValue("/new-dir")).toBeTruthy();
  expect(screen.getByDisplayValue("new-model")).toBeTruthy();
});
