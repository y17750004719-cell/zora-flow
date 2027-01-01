import { isValidSfntOrTtcHeader, systemFontsQuerySchema } from "@zora/shared";
import { describe, expect, it } from "vitest";

describe("system font contract", () => {
  it("accepts SFNT and TTC signatures and rejects short or web-font data", () => {
    for (const signature of ["OTTO", "ttcf", "true"]) {
      const bytes = new Uint8Array(12);
      bytes.set(new TextEncoder().encode(signature));
      expect(isValidSfntOrTtcHeader(bytes)).toBe(true);
    }
    expect(
      isValidSfntOrTtcHeader(
        Uint8Array.from([0, 1, 0, 0, ...new Array(8).fill(0)]),
      ),
    ).toBe(true);
    expect(isValidSfntOrTtcHeader(new TextEncoder().encode("wOF2"))).toBe(
      false,
    );
    expect(isValidSfntOrTtcHeader(new Uint8Array(11))).toBe(false);
    expect(systemFontsQuerySchema.parse({ cjkOnly: "false" }).cjkOnly).toBe(
      false,
    );
    expect(systemFontsQuerySchema.parse({ refresh: "true" }).refresh).toBe(
      true,
    );
    for (const value of ["yes", "1", "", 1, null]) {
      expect(systemFontsQuerySchema.safeParse({ cjkOnly: value }).success).toBe(
        false,
      );
      expect(systemFontsQuerySchema.safeParse({ refresh: value }).success).toBe(
        false,
      );
    }
  });
});
