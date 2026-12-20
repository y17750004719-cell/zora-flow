import type { ModelContext } from "@zora/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contextBudget } from "../../../apps/server/src/agent/context-budget.js";
import { contextConfig } from "../../../apps/server/src/config/context-config.js";

afterEach(() => vi.unstubAllEnvs());
const resolve = (profile: ModelContext) => ({
  route: "gateway/chat:model",
  profile,
  source: "configuration" as const,
});

describe("local context windows", () => {
  it.each([
    [{ maxInputTokens: 1048576 }, 256000, 204800, true],
    [{ contextWindow: 128000 }, 128000, 102400, false],
    [{ contextWindow: 8192 }, 8192, 6349, false],
    [{}, 256000, 204800, true],
    [{ contextWindow: 256000 }, 256000, 204800, false],
  ] as const)(
    "budgets %j within local policy and model safety",
    (profile, capacity, limit, limitedByUser) => {
      expect(contextBudget(resolve(profile), contextConfig({}))).toMatchObject({
        capacity,
        limit,
        limitedByUser,
        userLimit: 256000,
        threshold: 0.8,
      });
    },
  );

  it("preserves the real capacity independently of the local window", () => {
    expect(
      contextBudget(resolve({ maxInputTokens: 1048576 }), contextConfig({})),
    ).toMatchObject({ modelCapacity: 1048576, capacity: 256000 });
    expect(
      contextBudget(resolve({}), contextConfig({})).modelCapacity,
    ).toBeUndefined();
  });

  it("honors a smaller user limit and a custom trigger ratio", () => {
    expect(
      contextBudget(
        resolve({ contextWindow: 1048576 }),
        contextConfig({
          LOOMIC_USER_CONTEXT_LIMIT: "128000",
          LOOMIC_COMPACT_THRESHOLD: "0.6",
        }),
      ),
    ).toMatchObject({
      capacity: 128000,
      limit: 76800,
      userLimit: 128000,
      threshold: 0.6,
    });
  });

  it("keeps output reserve and separate input ceilings safe even at a 100% trigger", () => {
    const profile = { contextWindow: 8192, maxOutputTokens: 512 };
    const budget = contextBudget(
      resolve(profile),
      contextConfig({ LOOMIC_COMPACT_THRESHOLD: "1" }),
    );
    expect(budget.outputReserve).toBe(512);
    expect(budget.limit + budget.outputReserve).toBeLessThan(
      profile.contextWindow,
    );
    expect(
      contextBudget(
        resolve({ contextWindow: 128000, maxInputTokens: 32000 }),
        contextConfig({}),
      ).limit,
    ).toBeLessThan(32000);
    expect(() =>
      contextBudget(
        resolve({ contextWindow: 128000, maxInputTokens: 1000 }),
        contextConfig({}),
      ),
    ).toThrow(/输出预留/);
  });

  it("applies an explicitly configured unknown-route ceiling without reporting it as model capacity", () => {
    const policy = contextConfig({ LOOMIC_UNKNOWN_CONTEXT_LIMIT: "60000" });
    expect(contextBudget(resolve({}), policy)).toMatchObject({
      limit: 60000,
      capacity: 256000,
      modelCapacity: undefined,
    });
    expect(
      contextBudget(resolve({ contextWindow: 1048576 }), policy).limit,
    ).toBe(204800);
  });
});
