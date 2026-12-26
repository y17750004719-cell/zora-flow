import { UsageOnlyProviderRow } from "@/components/settings/provider-accounts/usage-only-provider-row";
import { configureUsageProvider } from "@/lib/provider-accounts-api";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/provider-accounts-api", () => ({
  configureUsageProvider: vi.fn(async () => ({})),
  refreshUsageProvider: vi.fn(async () => ({})),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("persists the selected region and clears dedicated credentials", async () => {
  render(
    <UsageOnlyProviderRow
      token="fixture"
      onRefresh={vi.fn()}
      item={{
        providerId: "minimax",
        displayName: "MiniMax",
        category: "usage-only",
        status: "available",
        checkedAt: "2026-01-01T00:00:00.000Z",
        region: "cn",
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /MiniMax/ }));
  fireEvent.click(screen.getByRole("button", { name: "地区" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "国际" }));
  await waitFor(() =>
    expect(configureUsageProvider).toHaveBeenCalledWith("fixture", "minimax", {
      enabled: true,
      connectionMode: "dedicated-key",
      region: "overseas",
    }),
  );
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "清除凭据" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "清除凭据" }));
  await waitFor(() =>
    expect(configureUsageProvider).toHaveBeenCalledWith("fixture", "minimax", {
      enabled: false,
      connectionMode: "dedicated-key",
      secret: null,
    }),
  );
});
