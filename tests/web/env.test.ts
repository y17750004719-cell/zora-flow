import { afterEach, describe, expect, it, vi } from "vitest";

import { getServerBaseUrl, loadWebEnv } from "@/lib/env";

describe("@zora/web env helpers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("loads without browser Supabase or Auth configuration", () => {
    expect(
      loadWebEnv(
        {},
        {
          NODE_ENV: "test",
          NEXT_PUBLIC_SERVER_BASE_URL: "http://localhost:4010",
        },
      ),
    ).toEqual({ serverBaseUrl: "http://localhost:4010" });
    expect(loadWebEnv({}, { NODE_ENV: "test" })).toEqual({
      serverBaseUrl: "http://localhost:3001",
    });
  });

  it("keeps getServerBaseUrl compatible with the default fallback", () => {
    vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", "");

    expect(getServerBaseUrl()).toBe("http://localhost:3001");
  });

  it("reads getServerBaseUrl from process env when configured", () => {
    vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", "http://localhost:4020");

    expect(getServerBaseUrl()).toBe("http://localhost:4020");
  });
});
