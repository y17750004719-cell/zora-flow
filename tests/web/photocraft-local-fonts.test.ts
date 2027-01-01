import { afterEach, describe, expect, it, vi } from "vitest";

const { apiResponse } = vi.hoisted(() => ({ apiResponse: vi.fn() }));
vi.mock("@/lib/server-api/client", () => ({
  apiResponse,
  authHeaders: () => ({ Authorization: "Bearer test" }),
}));
import {
  readLocalFont,
  setAutoRestoreLocalFonts,
} from "../../apps/web/src/lib/photocraft/local-fonts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("PhotoCraft local font safety", () => {
  it("rejects invalid headers before a font buffer can reach the editor bridge", async () => {
    apiResponse.mockResolvedValue({
      arrayBuffer: async () => new TextEncoder().encode("wOF2-bad-font").buffer,
    });
    await expect(readLocalFont("token", "opaque-id")).rejects.toThrow(
      "未发送给 PhotoCraft",
    );
  });

  it("keeps settings changes safe when local storage is unavailable", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("storage unavailable", "QuotaExceededError");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => setAutoRestoreLocalFonts(true)).not.toThrow();
  });

  it("accepts supported SFNT signatures", async () => {
    const bytes = new Uint8Array(12);
    bytes.set(new TextEncoder().encode("OTTO"));
    apiResponse.mockResolvedValue({ arrayBuffer: async () => bytes.buffer });
    await expect(readLocalFont("token", "opaque-id")).resolves.toBe(
      bytes.buffer,
    );
  });
});
