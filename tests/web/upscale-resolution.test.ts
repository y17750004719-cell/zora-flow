import { useLastUpscaleResolution } from "@/components/workflow/utils/upscale-resolution";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";

const storageKey = "zora:image-upscale-resolution:v1";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

it("starts without a default highlight and syncs selections across hooks and storage events", async () => {
  const first = renderHook(() => useLastUpscaleResolution());
  const second = renderHook(() => useLastUpscaleResolution());
  expect(first.result.current.lastResolution).toBeUndefined();
  expect(second.result.current.lastResolution).toBeUndefined();

  first.result.current.saveLastResolution("4k");
  await waitFor(() => {
    expect(first.result.current.lastResolution).toBe("4k");
    expect(second.result.current.lastResolution).toBe("4k");
  });
  expect(localStorage.getItem(storageKey)).toBe("4k");

  window.dispatchEvent(
    new StorageEvent("storage", { key: storageKey, newValue: "2k" }),
  );
  await waitFor(() => {
    expect(first.result.current.lastResolution).toBe("2k");
    expect(second.result.current.lastResolution).toBe("2k");
  });
});
