import { useProviderAccounts } from "@/hooks/use-provider-accounts";
import { fetchProviderAccounts } from "@/lib/provider-accounts-api";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/provider-accounts-api", () => ({
  fetchProviderAccounts: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it("refreshes system account statuses on focus without forcing every usage provider", async () => {
  vi.mocked(fetchProviderAccounts).mockResolvedValue({
    autoSwitchAccounts: true,
    providers: [],
    usageProviders: [],
  });
  renderHook(() => useProviderAccounts("fixture"));
  await waitFor(() => expect(fetchProviderAccounts).toHaveBeenCalledTimes(1));
  act(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
  });
  await waitFor(() => expect(fetchProviderAccounts).toHaveBeenCalledTimes(2));
  expect(fetchProviderAccounts).toHaveBeenLastCalledWith(
    "fixture",
    false,
    true,
  );
});
